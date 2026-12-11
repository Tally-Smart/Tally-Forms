import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { can, canSetRights, destroySession, requireDeveloper, requireStaff, requireUser, requireUserAdmin, type SessionUser } from '../auth.js';
import { CARD_IDS, isCardId, setCardEmails, setManagerCards, setSuperManager, cardLabel, sendsEmail } from '../managers/rights.js';
import { ensureDeveloper, setDeveloper } from '../suggestions/model.js';
import { ManagerLimitError, ensureManager, setManager } from '../leave/model.js';
import { one, query } from '../db.js';
import { getForm } from '../forms/registry.js';
import { hasTalqNumber } from '../forms/talq.js';
import { changedFields, mergeEdits } from '../forms/validate.js';
import { audit } from '../lib/audit.js';
import { SlidingWindow } from '../lib/rate-limit.js';
import { PASSWORD_MIN_LENGTH, hashPassword, verifyPassword } from '../lib/crypto.js';
import { HttpError, parse } from '../lib/errors.js';
import { parseEmailList } from '../lib/mailer.js';
import { getRecipients, setRecipients } from '../lib/settings.js';
import { deleteSubmission, emailSubmission, emailTechnician, technicianEmail, finaliseSubmission, getSubmission, updateDraft, refreshExcel, countSubmissionsBetween, deleteSubmissionsBetween } from '../lib/submissions.js';

const password = z.string().min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`).max(200);

/**
 * The Super Manager's account can only be changed by themselves or the developer, so a manager with the Users
 * right can't reset their password or take their access away.
 */
async function guardSuperManager(me: SessionUser, id: string): Promise<void> {
  if (me.isDeveloper) return;
  // The developer is above everyone: only the developer changes the developer's account.
  if (await one('SELECT 1 FROM users WHERE id = $1 AND is_developer', [id])) throw new HttpError(403, 'Only the developer can change the developer\'s account');
  if (me.isSuperManager) return;
  if (await one('SELECT 1 FROM users WHERE id = $1 AND is_super_manager', [id])) throw new HttpError(403, 'Only the Manager or the developer can change the Manager\'s account');
}

export default async function adminApi(app: FastifyInstance) {
  // Every route here needs a signed-in user.
  app.addHook('preHandler', async (req) => {
    if (req.url.startsWith('/api/admin/')) requireUser(req);
  });

  // ------------------------------------------------------------ submissions
  app.post<{ Params: { id: string } }>('/api/admin/submissions/:id/email', async (req) => {
    const sub = await getSubmission(req.params.id);
    if (!sub) throw new HttpError(404, 'Submission not found');
    if (sub.status === 'review') throw new HttpError(400, 'Review this submission and make the final submit before emailing it.');
    if (sub.status !== 'final') throw new HttpError(400, 'The technician has not made the final submit yet.');
    const first = sub.email_status === 'not_sent';
    const status = await emailSubmission(sub);
    await audit(req, { action: 'submission.email', summary: `${first ? 'Email now' : 'Sent again by email'}: ${sub.reference} (${status.replace('_', ' ')})` });
    await refreshExcel();
    if (status !== 'sent') {
      const why: Record<string, string> = {
        no_recipients: 'No recipients are set for this form. The manager adds them under Manager portal › Form settings.',
        not_configured: 'Outgoing email is not set up yet (fill in the SMTP_ lines in the server .env file and restart).',
        failed: 'Sending failed. See the error shown on the submission.',
      };
      throw new HttpError(400, why[status] ?? 'Not sent');
    }
    return { ok: true };
  });

  // Review: a project manager edits a technician's submission, then makes the final submit.
  async function reviewed(req: FastifyRequest<{ Params: { id: string } }>) {
    const sub = await getSubmission(req.params.id);
    const def = sub && getForm(sub.form_slug);
    if (!sub || !def) throw new HttpError(404, 'Submission not found');
    if (sub.status !== 'review') throw new HttpError(409, `${sub.reference} has already been finalised and can no longer be edited.`);
    const { data, errors } = mergeEdits(def, sub.data, req.body);
    if (errors.length) throw new HttpError(400, 'Please check the form', errors);
    return { sub, def, data };
  }

  app.post<{ Params: { id: string } }>('/api/admin/submissions/:id/review', async (req) => {
    const { sub, def, data } = await reviewed(req);
    await updateDraft(sub, def, data);
    await audit(req, { action: 'submission.edit', summary: `Edited ${sub.reference} (waiting for review)`, detail: { changed: changedFields(def, sub.data, data) } });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/submissions/:id/finalise', async (req) => {
    const { sub, def, data } = await reviewed(req);
    if (def.referenceField && !hasTalqNumber(data[def.referenceField])) {
      throw new HttpError(400, 'Fill in the TALQ number before the final submit (it cannot be TBC).');
    }
    const before = sub.reference;
    const changed = changedFields(def, sub.data, data);
    let done;
    try {
      done = await finaliseSubmission(sub, def, data, requireUser(req).name);
    } catch (e: any) {
      if (e.code === 'ALREADY_FINAL') throw new HttpError(409, 'Someone else has already finalised this submission.');
      throw e;
    }
    await audit(req, { action: 'submission.finalise', summary: `Final submit of ${before} as ${done.reference}`, detail: { changed } });
    return { ok: true, id: done.id, reference: done.reference };
  });

  // Send the technician their copy again (draft while waiting for review, otherwise the final copy).
  app.post<{ Params: { id: string } }>('/api/admin/submissions/:id/email-technician', async (req) => {
    const sub = await getSubmission(req.params.id);
    if (!sub) throw new HttpError(404, 'Submission not found');
    const to = technicianEmail(sub);
    if (!to) throw new HttpError(400, 'No technician email on this submission. Add it with Review, edit & submit.');
    const kind = sub.status === 'final' ? 'final' : 'draft';
    const r = await emailTechnician(sub.id, kind);
    if (!r) throw new HttpError(400, 'This submission cannot be emailed to the technician.');
    await audit(req, { action: 'submission.tech_email', summary: `${kind === 'final' ? 'Final' : 'Draft'} copy of ${sub.reference} sent again to technician ${to} (${r.status.replace('_', ' ')})` });
    if (r.status === 'not_configured') throw new HttpError(400, 'Outgoing email is not set up yet (fill in the SMTP_ lines in the server .env file and restart).');
    if (r.status === 'failed') throw new HttpError(400, `Sending failed: ${r.error ?? 'unknown error'}`);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/submissions/:id', async (req) => {
    const sub = await getSubmission(req.params.id);
    if (!sub) throw new HttpError(404, 'Submission not found');
    await deleteSubmission(sub);
    await audit(req, { action: 'submission.delete', summary: `Deleted submission ${sub.reference}` });
    await refreshExcel();
    return { ok: true };
  });

  // ------------------------------------------------------------ recipients
  app.post<{ Params: { slug: string } }>('/api/admin/forms/:slug/recipients', async (req) => {
    // Form settings are a Manager portal card: only the manager (and the developer with manager rights) change them.
    if (!can(requireStaff(req), 'form_settings')) throw new HttpError(403, 'You don\'t have the Form settings right');
    const def = getForm(req.params.slug);
    if (!def) throw new HttpError(404, 'Form not found');
    const body = parse(z.object({ emails: z.string().max(5000) }), req.body);
    const { emails, bad } = parseEmailList(body.emails);
    if (bad.length) throw new HttpError(400, `Not a valid email address: ${bad.join(', ')}`);
    const before = await getRecipients(def.slug);
    await setRecipients(def.slug, emails);
    await audit(req, {
      action: 'form.recipients',
      summary: `Set ${def.title} recipients to ${emails.length ? emails.join(', ') : '(nobody)'}`,
      detail: { before, after: emails },
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ users
  app.post('/api/admin/users', async (req) => {
    requireUserAdmin(req);
    const body = parse(
      z.object({ name: z.string().trim().min(1).max(100), email: z.string().trim().toLowerCase().email(), job_title: z.string().trim().max(100).default(''), password, role: z.enum(['user', 'technician']).default('user') }),
      req.body,
    );
    const exists = await one('SELECT 1 FROM users WHERE email = $1', [body.email]);
    if (exists) throw new HttpError(409, 'A user with that email already exists');
    await query('INSERT INTO users (name, email, password_hash, role, job_title) VALUES ($1, $2, $3, $4, $5)', [body.name, body.email, await hashPassword(body.password), body.role, body.job_title]);
    await audit(req, { action: 'user.create', summary: `Added ${body.role === 'technician' ? 'technician' : 'user'} ${body.name} (${body.email})` });
    await ensureDeveloper(); // the developer's account may be added after the first start
    await ensureManager(); // likewise the manager's
    return { ok: true };
  });

  // Hand the developer role to someone else. Only the developer can do this, so there is always exactly one.
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/developer', async (req) => {
    const me = requireDeveloper(req);
    const u = await one<{ id: string; name: string; email: string; role: string }>('SELECT id, name, email, role FROM users WHERE id = $1 AND active', [req.params.id]);
    if (!u) throw new HttpError(404, 'User not found or disabled');
    if (u.role === 'technician') throw new HttpError(400, 'A technician cannot be the developer. Make them a normal user first.');
    if (u.id === me.id) return { ok: true };
    await setDeveloper(u.id);
    await audit(req, { action: 'user.developer', summary: `${me.name} made ${u.name} (${u.email}) the developer` });
    return { ok: true };
  });

  // Add or remove a manager (up to MAX_MANAGERS, always at least one unless there is a Super Manager). Anyone who
  // manages users (developer, Super Manager, managers with the Users right) can do this.
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/manager', async (req) => {
    const me = requireUserAdmin(req);
    const body = parse(z.object({ on: z.boolean().default(true) }), req.body ?? {});
    const u = await one<{ id: string; name: string; email: string; role: string; is_manager: boolean }>('SELECT id, name, email, role, is_manager FROM users WHERE id = $1 AND active', [req.params.id]);
    if (!u) throw new HttpError(404, 'User not found or disabled');
    if (body.on && u.role === 'technician') throw new HttpError(400, 'A subcontractor cannot be a manager. Make them a Tally Employee first.');
    if (u.is_manager === body.on) return { ok: true };
    try {
      await setManager(u.id, body.on);
    } catch (e) {
      if (e instanceof ManagerLimitError) throw new HttpError(400, e.message);
      throw e;
    }
    await audit(req, { action: 'user.manager', summary: body.on ? `${me.name} made ${u.name} (${u.email}) a manager` : `${me.name} removed ${u.name} (${u.email}) as manager` });
    return { ok: true };
  });

  // ------------------------------------------------------------ Super Manager + Manager Portal Rights
  // Hand the Super Manager role to someone (on), or take it away (off). The Super Manager and the developer only.
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/super-manager', async (req) => {
    const me = requireStaff(req);
    if (!canSetRights(me)) throw new HttpError(403, 'Only the Manager or the developer can change who the Manager is');
    const body = parse(z.object({ on: z.boolean().default(true) }), req.body ?? {});
    const u = await one<{ id: string; name: string; email: string; role: string; is_super_manager: boolean }>('SELECT id, name, email, role, is_super_manager FROM users WHERE id = $1 AND active', [req.params.id]);
    if (!u) throw new HttpError(404, 'User not found or disabled');
    if (u.role === 'technician') throw new HttpError(400, 'A subcontractor cannot be the Manager. Make them a Tally Employee first.');
    if (u.is_super_manager === body.on) return { ok: true };
    if (!body.on && !(await one('SELECT 1 FROM users WHERE is_manager AND active'))) {
      throw new HttpError(400, 'Add a Portal Admin before removing the Manager, so someone can still accept leave and overtime.');
    }
    await setSuperManager(body.on ? u.id : null);
    await audit(req, { action: 'user.super_manager', summary: body.on ? `${me.name} made ${u.name} (${u.email}) the Manager` : `${me.name} removed ${u.name} (${u.email}) as Manager` });
    return { ok: true };
  });

  // The ticks for every manager at once: { rights: { <user id>: [card, ...] } }.
  app.post('/api/admin/manager-rights', async (req) => {
    const me = requireStaff(req);
    if (!canSetRights(me)) throw new HttpError(403, 'Only the Manager (or the developer) sets Manager Portal Rights');
    const body = parse(z.object({ rights: z.record(z.string(), z.array(z.string()).max(CARD_IDS.length)) }), req.body);
    const managers = (await query<{ id: string; name: string }>('SELECT id, name FROM users WHERE is_manager AND active')).rows;
    const changes: string[] = [];
    for (const m of managers) {
      const want = body.rights[m.id];
      if (!want) continue;
      const cards = want.filter(isCardId);
      await setManagerCards(m.id, cards);
      changes.push(`${m.name}: ${cards.length === CARD_IDS.length ? 'every card' : cards.length ? cards.map(cardLabel).join(', ') : 'no cards'}`);
    }
    await audit(req, { action: 'manager.rights', summary: `${me.name} set Manager Portal Rights. ${changes.join('; ')}` });
    return { ok: true };
  });

  // Who a card's emails go to. Empty = back to the default (the Super Manager plus the ticked Portal Admins).
  app.post<{ Params: { card: string } }>('/api/admin/manager-rights/emails/:card', async (req) => {
    const me = requireStaff(req);
    if (!canSetRights(me)) throw new HttpError(403, 'Only the Manager (or the developer) sets who card emails go to');
    const card = req.params.card;
    if (!isCardId(card) || !sendsEmail(card)) throw new HttpError(404, 'That card sends no emails');
    const body = parse(z.object({ emails: z.string().max(2000).default('') }), req.body ?? {});
    const { emails, bad } = parseEmailList(body.emails);
    if (bad.length) throw new HttpError(400, `Not a valid email address: ${bad.join(', ')}`);
    await setCardEmails(card, emails.length ? emails : null);
    await audit(req, { action: 'manager.card_emails', summary: `${me.name} set ${cardLabel(card)} emails to ${emails.length ? emails.join(', ') : 'the default (Manager and ticked Portal Admins)'}` });
    return { ok: true };
  });

  // Technician or normal user. They are signed out so the new access applies straight away.
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/role', async (req) => {
    const me = requireUserAdmin(req);
    const body = parse(z.object({ role: z.enum(['user', 'technician']) }), req.body);
    if (req.params.id === me.id) throw new HttpError(400, 'You cannot change your own access');
    const u = await one<{ name: string; email: string; is_developer: boolean; is_manager: boolean; is_super_manager: boolean; role: string }>('SELECT name, email, is_developer, is_manager, is_super_manager, role FROM users WHERE id = $1', [req.params.id]);
    if (!u) throw new HttpError(404, 'User not found');
    await guardSuperManager(me, req.params.id);
    if (u.is_super_manager && body.role === 'technician') throw new HttpError(400, 'The Manager cannot be a subcontractor. Hand the Manager role to someone else first.');
    if (u.is_developer && body.role === 'technician') throw new HttpError(400, 'The developer cannot be a technician. Make someone else the developer first.');
    if (u.is_manager && body.role === 'technician') throw new HttpError(400, 'A Portal Admin cannot be a subcontractor. Remove their Portal Admin role first.');
    if (u.role === body.role) return { ok: true };
    await query('UPDATE users SET role = $2, updated_at = now() WHERE id = $1', [req.params.id, body.role]);
    await query('DELETE FROM sessions WHERE user_id = $1', [req.params.id]);
    await audit(req, { action: 'user.role', summary: `Made ${u.name} (${u.email}) ${body.role === 'technician' ? 'a technician' : 'a normal user'}` });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id', async (req) => {
    const me = requireUserAdmin(req);
    const body = parse(z.object({ active: z.boolean() }), req.body);
    if (req.params.id === me.id) throw new HttpError(400, 'You cannot disable your own account');
    if (!body.active && (await one('SELECT 1 FROM users WHERE id = $1 AND is_developer', [req.params.id]))) {
      throw new HttpError(400, 'This user is the developer. Make someone else the developer first.');
    }
    await guardSuperManager(me, req.params.id);
    if (!body.active && (await one('SELECT 1 FROM users WHERE id = $1 AND is_super_manager', [req.params.id]))) {
      throw new HttpError(400, 'This user is the Manager. Hand the role to someone else first.');
    }
    if (!body.active && (await one('SELECT 1 FROM users WHERE id = $1 AND is_manager', [req.params.id]))) {
      throw new HttpError(400, 'This user is a Portal Admin. Remove their Portal Admin role first.');
    }
    const u = await one('UPDATE users SET active = $2, updated_at = now() WHERE id = $1 RETURNING name, email', [req.params.id, body.active]);
    if (!u) throw new HttpError(404, 'User not found');
    if (!body.active) await query('DELETE FROM sessions WHERE user_id = $1', [req.params.id]);
    await audit(req, { action: body.active ? 'user.enable' : 'user.disable', summary: `${body.active ? 'Enabled' : 'Disabled'} user ${u.name} (${u.email})` });
    return { ok: true };
  });

  // Edit a user's details: name, email (their login) and job title. Manager and developer only.
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/details', async (req) => {
    await guardSuperManager(requireUserAdmin(req), req.params.id);
    const body = parse(
      z.object({ name: z.string().trim().min(1).max(100), email: z.string().trim().toLowerCase().email(), job_title: z.string().trim().max(100).default('') }),
      req.body,
    );
    const u = await one<{ name: string; email: string; job_title: string }>('SELECT name, email, job_title FROM users WHERE id = $1', [req.params.id]);
    if (!u) throw new HttpError(404, 'User not found');
    if (body.email !== u.email && (await one('SELECT 1 FROM users WHERE email = $1 AND id <> $2', [body.email, req.params.id]))) {
      throw new HttpError(409, 'Another user already signs in with that email');
    }
    await query('UPDATE users SET name = $2, email = $3, job_title = $4, updated_at = now() WHERE id = $1', [req.params.id, body.name, body.email, body.job_title]);
    const changes = [
      body.name !== u.name ? `name "${u.name}" → "${body.name}"` : '',
      body.email !== u.email ? `email ${u.email} → ${body.email}` : '',
      body.job_title !== u.job_title ? `job title "${u.job_title || '—'}" → "${body.job_title || '—'}"` : '',
    ].filter(Boolean);
    if (changes.length) await audit(req, { action: 'user.edit', summary: `Edited user ${body.name}: ${changes.join(', ')}` });
    return { ok: true };
  });

  // Delete a user for good. Their personal information, documents and certificates go with them; leave, overtime,
  // submissions and suggestions they made are kept (with their name on them). Not yourself, the developer or the manager.
  app.delete<{ Params: { id: string } }>('/api/admin/users/:id', async (req) => {
    const me = requireUserAdmin(req);
    if (req.params.id === me.id) throw new HttpError(400, 'You cannot delete your own account');
    const u = await one<{ name: string; email: string; is_developer: boolean; is_manager: boolean; is_super_manager: boolean }>('SELECT name, email, is_developer, is_manager, is_super_manager FROM users WHERE id = $1', [req.params.id]);
    if (!u) throw new HttpError(404, 'User not found');
    if (u.is_super_manager) throw new HttpError(400, 'This user is the Manager. Hand the role to someone else first.');
    if (u.is_developer) throw new HttpError(400, 'This user is the developer. Make someone else the developer first.');
    if (u.is_manager) throw new HttpError(400, 'This user is a Portal Admin. Remove their Portal Admin role first.');
    await query('DELETE FROM users WHERE id = $1', [req.params.id]);
    await audit(req, { action: 'user.delete', summary: `Deleted user ${u.name} (${u.email})` });
    return { ok: true };
  });

  // Hard reset: the manager or developer sets a new password without the old one. Your own needs your current password.
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/password', async (req) => {
    const me = requireUserAdmin(req);
    if (req.params.id === me.id) throw new HttpError(400, 'Change your own password under your name (you need your current password)');
    await guardSuperManager(me, req.params.id);
    const body = parse(z.object({ password }), req.body);
    const u = await one('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1 RETURNING name', [req.params.id, await hashPassword(body.password)]);
    if (!u) throw new HttpError(404, 'User not found');
    await query('DELETE FROM sessions WHERE user_id = $1', [req.params.id]);
    await audit(req, { action: 'user.password_reset', summary: `Reset the password of ${u.name}` });
    return { ok: true };
  });

  // ------------------------------------------------------------ settings: clear submissions
  // Deleting is only done after the user signs in again with their password, and only if the
  // number of submissions in the range is still what they were shown.
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date').refine((v) => !Number.isNaN(Date.parse(v)), 'must be a date');
  const range = z
    .object({ from: day, to: day })
    .refine((r) => r.from <= r.to, { message: 'The "From" date must be on or before the "To" date', path: ['from'] });

  app.post('/api/admin/settings/clear/preview', async (req) => {
    const body = parse(range, req.body);
    const { total, byForm } = await countSubmissionsBetween(body.from, body.to);
    return { total, byForm: byForm.map((f) => ({ title: getForm(f.form_slug)?.title ?? f.form_slug, n: f.n })) };
  });

  // Wrong passwords per user; 5 in 15 minutes signs them out.
  const clearFailures = new SlidingWindow(15 * 60_000);
  app.post('/api/admin/settings/clear', async (req, reply) => {
    const u = requireUser(req);
    const body = parse(
      z.object({ from: day, to: day, expected: z.coerce.number().int().min(1), password: z.string().min(1, 'is required') }).refine((r) => r.from <= r.to, {
        message: 'The "From" date must be on or before the "To" date',
        path: ['from'],
      }),
      req.body,
    );
    const row = await one<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [u.id]);
    if (!row || !(await verifyPassword(body.password, row.password_hash))) {
      const failed = clearFailures.hit(u.id);
      await audit(req, { action: 'settings.clear_failed', summary: `Wrong password when clearing submissions from ${body.from} to ${body.to}` });
      if (failed >= 5) {
        clearFailures.reset(u.id);
        await destroySession(req, reply);
        throw new HttpError(401, 'Too many wrong passwords. You have been signed out.');
      }
      throw new HttpError(400, 'Incorrect password. Nothing was deleted.');
    }
    clearFailures.reset(u.id);
    const { total } = await countSubmissionsBetween(body.from, body.to);
    if (total !== body.expected) {
      throw new HttpError(409, `There are now ${total} submission(s) in this range, not ${body.expected}. Nothing was deleted. Check again.`);
    }
    const refs = await deleteSubmissionsBetween(body.from, body.to);
    await audit(req, {
      action: 'submission.clear_range',
      summary: `Cleared ${refs.length} submission(s) made from ${body.from} to ${body.to}`,
      detail: { from: body.from, to: body.to, references: refs },
    });
    return { ok: true, deleted: refs.length };
  });
}
