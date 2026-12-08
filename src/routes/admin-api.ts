import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth.js';
import { config } from '../config.js';
import { one, query } from '../db.js';
import { getForm } from '../forms/registry.js';
import { audit } from '../lib/audit.js';
import { PASSWORD_MIN_LENGTH, hashPassword } from '../lib/crypto.js';
import { HttpError, parse } from '../lib/errors.js';
import { parseEmailList, sendMail } from '../lib/mailer.js';
import { RETENTION_MAX, RETENTION_MIN, getRecipients, setRecipients, setRetentionDays } from '../lib/settings.js';
import { deleteSubmission, emailSubmission, getSubmission, refreshExcel, retentionSweep, type SubmissionRow } from '../lib/submissions.js';

const password = z.string().min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`).max(200);

export default async function adminApi(app: FastifyInstance) {
  // Every route here needs a signed-in user.
  app.addHook('preHandler', async (req) => {
    if (req.url.startsWith('/api/admin/')) requireUser(req);
  });

  // ------------------------------------------------------------ submissions
  app.post<{ Params: { id: string } }>('/api/admin/submissions/:id/email', async (req) => {
    const sub = await getSubmission(req.params.id);
    if (!sub) throw new HttpError(404, 'Submission not found');
    const status = await emailSubmission(sub);
    await audit(req, { action: 'submission.email', summary: `Sent ${sub.reference} by email again (${status.replace('_', ' ')})` });
    await refreshExcel();
    if (status !== 'sent') {
      const why: Record<string, string> = {
        no_recipients: 'No recipients are set for this form. Add them under Forms & links.',
        not_configured: 'Outgoing email is not set up yet (see Settings).',
        failed: 'Sending failed. See the error shown on the submission.',
      };
      throw new HttpError(400, why[status] ?? 'Not sent');
    }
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
    const body = parse(z.object({ name: z.string().trim().min(1).max(100), email: z.string().trim().toLowerCase().email(), password }), req.body);
    const exists = await one('SELECT 1 FROM users WHERE email = $1', [body.email]);
    if (exists) throw new HttpError(409, 'A user with that email already exists');
    await query('INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)', [body.name, body.email, await hashPassword(body.password)]);
    await audit(req, { action: 'user.create', summary: `Added user ${body.name} (${body.email})` });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id', async (req) => {
    const me = requireUser(req);
    const body = parse(z.object({ active: z.boolean() }), req.body);
    if (req.params.id === me.id) throw new HttpError(400, 'You cannot disable your own account');
    const u = await one('UPDATE users SET active = $2, updated_at = now() WHERE id = $1 RETURNING name, email', [req.params.id, body.active]);
    if (!u) throw new HttpError(404, 'User not found');
    if (!body.active) await query('DELETE FROM sessions WHERE user_id = $1', [req.params.id]);
    await audit(req, { action: body.active ? 'user.enable' : 'user.disable', summary: `${body.active ? 'Enabled' : 'Disabled'} user ${u.name} (${u.email})` });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/password', async (req) => {
    const body = parse(z.object({ password }), req.body);
    const u = await one('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1 RETURNING name', [req.params.id, await hashPassword(body.password)]);
    if (!u) throw new HttpError(404, 'User not found');
    await query('DELETE FROM sessions WHERE user_id = $1', [req.params.id]);
    await audit(req, { action: 'user.password_reset', summary: `Reset the password of ${u.name}` });
    return { ok: true };
  });

  // ------------------------------------------------------------ settings
  app.post('/api/admin/settings/retention', async (req) => {
    const body = parse(
      z.object({
        days: z.coerce
          .number()
          .int('must be a whole number')
          .min(RETENTION_MIN, `must be at least ${RETENTION_MIN}`)
          .max(RETENTION_MAX, `must be at most ${RETENTION_MAX}`),
      }),
      req.body,
    );
    await setRetentionDays(body.days);
    await audit(req, { action: 'settings.retention', summary: `Set submissions to be kept for ${body.days} days` });
    await retentionSweep();
    return { ok: true };
  });

  app.post('/api/admin/settings/test-email', async (req) => {
    const body = parse(z.object({ to: z.string().trim().email() }), req.body);
    try {
      await sendMail({
        to: [body.to],
        subject: 'Tally Forms test email',
        text: `This is a test from ${config.publicUrl}. Outgoing email works.`,
        html: `<p>This is a test from <b>${config.publicUrl}</b>. Outgoing email works.</p>`,
      });
    } catch (e) {
      throw new HttpError(400, `Could not send: ${(e as Error).message}`);
    }
    await audit(req, { action: 'settings.test_email', summary: `Sent a test email to ${body.to}` });
    return { ok: true };
  });

  app.post('/api/admin/settings/send-unsent', async (req) => {
    const rows = (await query<SubmissionRow>(`SELECT * FROM submissions WHERE email_status IN ('not_configured','failed','no_recipients','pending') ORDER BY created_at`)).rows;
    let sent = 0;
    for (const s of rows) if ((await emailSubmission(s)) === 'sent') sent++;
    await audit(req, { action: 'submission.send_unsent', summary: `Sent ${sent} of ${rows.length} unsent submission(s) by email` });
    await refreshExcel();
    return { ok: true, sent, total: rows.length };
  });
}
