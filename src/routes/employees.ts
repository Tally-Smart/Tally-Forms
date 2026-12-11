import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireManager, requireStaff, type SessionUser } from '../auth.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, raw, type Raw } from '../lib/html.js';
import { NO_BALANCE, SECTIONS, age, since, cleanInfo, completeness, fmtDays, getProfile, leaveBalances, MONTHLY_ACCRUAL, saveInfo, setLeaveDays, type Info, type InfoField } from '../employees/model.js';
import { BALANCE_TYPES, TYPES, addDays, fmtDay, todaySA, validIsoDate } from '../leave/model.js';
import { adminPage, fmtDateTime } from '../views/layout.js';
import { OWN_KINDS, docExpiryState, listDocs, passportState } from '../employees/documents.js';
import { docsBlock, ownSection, ownUploadForm } from './employee-docs.js';
import { sendPage, staffPageUser } from '../lib/pages.js';

// Personal information: each employee fills in their own in the Employee portal.
// Employees page (in the Manager portal): the manager sees everyone's (users, not technicians) and keeps their leave days left.

function input(f: InfoField, v: string) {
  const common = html`name="${f.name}" maxlength="${f.max ?? 150}"${f.placeholder ? html` placeholder="${f.placeholder}"` : ''}`;
  if (f.type === 'textarea') return html`<textarea ${common} rows="3">${v}</textarea>`;
  return html`<input type="${f.type ?? 'text'}" ${common} value="${v}"${f.type === 'date' ? raw(` max="${todaySA()}"`) : ''}${f.type === 'tel' ? raw(' inputmode="tel" autocomplete="tel"') : ''}>`;
}

function shown(f: InfoField, v: string) {
  if (!v) return html`<span class="muted">—</span>`;
  if (f.type === 'date') {
    const a = f.since ? since(v) : age(v);
    return html`${fmtDay(v)}${a !== null ? html` <small class="muted">(${a})</small>` : ''}`;
  }
  if (f.type === 'tel') return html`<a href="tel:${v.replace(/[^\d+]/g, '')}">${v}</a>`;
  if (f.type === 'email') return html`<a href="mailto:${v}">${v}</a>`;
  return html`<span class="pre">${v}</span>`;
}

/** The personal information form, for the Employee portal (users) and the Subcontractor portal (technicians). */
export async function profilePage(user: SessionUser, where: { portal: string; href: string; api: string; active: string; medicals?: boolean }): Promise<string> {
  const p = await getProfile(user.id);
  const docs = where.medicals ? ((await listDocs([user.id])).get(user.id) ?? []) : [];
  const medicals = docs.filter((d) => d.kind === 'medical').length;
  const info: Info = p?.info ?? {};
  const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="${where.href}">← ${where.portal}</a></div>
      <form class="profile-form" data-api="${where.api}" data-ok="Personal information saved" data-done="${where.href}">
        <p class="hint">Only you and the manager can see this. Keep it up to date so we can reach you, and your family, when it matters.
          The one exception: the day and month of your birthday (not the year) shows to colleagues under Upcoming birthdays in the Employee portal.
          ${p?.info_updated_at ? html`Last saved ${fmtDateTime(p.info_updated_at)}.` : ''}</p>
        ${SECTIONS.map(
          (s) => html`<section class="card">
            <h2>${s.title}</h2>
            ${s.hint ? html`<p class="hint">${s.hint}</p>` : ''}
            <div class="pgrid">${s.fields.map((f) => html`<label class="fld ${f.span ? 'span' : ''}"><span>${f.label}</span>${input(f, info[f.name] ?? '')}</label>`)}</div>
          </section>`,
        )}
        <p class="form-msg"></p>
        <div class="review-actions"><a class="btn btn-ghost" href="${where.href}">Cancel</a><button class="btn btn-primary" type="submit">Save personal information</button></div>
      </form>
      ${where.medicals
        ? html`<section class="card" id="medicals">
            <div class="card-h"><h2>Medicals</h2><span class="right muted">${medicals} of ${OWN_KINDS.medical.max}</span></div>
            ${ownUploadForm('medical', medicals)}
            <p class="hint">Uploads are saved straight away; you don't need to press Save personal information.</p>
            ${ownSection('medical', user.id, user.name.split(' ')[0], docs, { manage: false, own: true, where: '' })}
          </section>`
        : ''}`;
  return adminPage({ title: 'Personal information', kicker: where.portal, active: where.active, user, body, scripts: where.medicals ? ['/assets/employee-docs.js'] : undefined });
}

/** A person's details, laid out in boxes: used on the Employees and Subcontractors pages. */
export function infoSections(info: Info): Raw {
  return html`<div class="emp-secs">${SECTIONS.map(
    (s) => html`<section class="emp-sec"><h3>${s.title}</h3><div class="emp-fields">${s.fields.map(
      (f) => html`<div class="emp-f ${f.type === 'textarea' ? 'wide' : ''}"><span>${f.label}</span><div>${shown(f, info[f.name] ?? '')}</div></div>`,
    )}</div></section>`,
  )}</div>`;
}

const leaveDaysSchema = z.object({ days: z.union([z.string(), z.number()]).optional(), next: z.string().optional() });

export default async function employeeRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ the employee's own form
  app.get('/admin/portal/profile', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    return sendPage(reply, await profilePage(user, { portal: 'Employee portal', href: '/admin/portal', api: '/api/admin/portal/profile', active: 'portal', medicals: true }));
  });

  app.post('/api/admin/portal/profile', async (req) => {
    const user = requireStaff(req);
    const r = cleanInfo(req.body);
    if ('error' in r) throw new HttpError(400, r.error);
    await saveInfo(user.id, r.info);
    // The values themselves are personal: the audit log only records that they changed.
    await audit(req, { action: 'profile.update', summary: `${user.name} updated their personal information` });
    return { ok: true };
  });

  // ------------------------------------------------------------------ Employees (manager only)
  app.get('/admin/employees', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!user.isManager) return reply.redirect('/admin/portal');
    const year = Number(todaySA().slice(0, 4));
    const rows = (
      await query<{
        id: string; name: string; email: string; is_manager: boolean; is_developer: boolean;
        info: Info | null; info_updated_at: Date | null; leave_days_left: string | null; leave_days_updated_at: Date | null; leave_days_updated_by: string | null;
        taken: number; review: number;
      }>(
        `SELECT u.id, u.name, u.email, u.is_manager, u.is_developer,
                p.info, p.info_updated_at, p.leave_days_left, p.leave_days_updated_at, p.leave_days_updated_by,
                coalesce((SELECT sum(days) FROM leave_requests l WHERE l.user_id = u.id AND l.status = 'accepted' AND extract(year FROM l.off_start) = $1), 0)::int AS taken,
                coalesce((SELECT sum(days) FROM leave_requests l WHERE l.user_id = u.id AND l.status = 'in_review'), 0)::int AS review
           FROM users u LEFT JOIN employee_profiles p ON p.user_id = u.id
          WHERE u.active AND u.role = 'user'
          ORDER BY u.name`,
        [year],
      )
    ).rows;
    const balances = await leaveBalances(rows.map((r) => r.id), BALANCE_TYPES);
    const docs = await listDocs(rows.map((r) => r.id));
    const counted = BALANCE_TYPES.map((t) => TYPES[t].toLowerCase()).join(' and ');

    const card = (e: (typeof rows)[number]) => {
      const info = e.info ?? {};
      const b = balances.get(e.id) ?? NO_BALANCE;
      const myDocs = docs.get(e.id) ?? [];
      const warnings = myDocs.filter((d) => d.kind === 'warning').length;
      const passports = myDocs.filter((d) => d.kind === 'passport');
      const passOk = passports.some((d) => passportState(d.expires_on, todaySA()) !== 'expired');
      const meds = myDocs.filter((d) => d.kind === 'medical');
      const medExpired = meds.length > 0 && meds.every((d) => docExpiryState(d.expires_on, todaySA(), OWN_KINDS.medical.warnDays) === 'expired');
      const c = completeness(info);
      const status = e.info_updated_at
        ? html`<span class="pill ${c.filled === c.total ? 'ok' : 'warn'}" title="Updated ${fmtDateTime(e.info_updated_at)}">${c.filled === c.total ? 'Complete' : `${c.filled} of ${c.total} filled in`}</span>`
        : html`<span class="pill bad">Not filled in yet</span>`;
      return html`<details class="card emp" data-name="${e.name.toLowerCase()} ${e.email}">
        <summary class="emp-h">
          <span class="av big">${e.name.trim().charAt(0).toUpperCase()}</span>
          <span class="emp-who"><b>${e.name}</b>${e.is_manager ? html` <span class="pill mgr">Manager</span>` : ''}${e.is_developer ? html` <span class="pill dev">Developer</span>` : ''}
            <small class="muted">${e.email}${info.cell ? html` · ${info.cell}` : ''}</small></span>
          <span class="emp-days" title="Leave days left"><b class="${b.left !== null && b.left < 0 ? 'neg' : ''}">${b.left === null ? '—' : fmtDays(b.left)}</b><small>days left</small></span>
          ${passports.length ? (passOk ? '' : html`<span class="pill bad" title="Passport copy">Passport expired</span>`) : html`<span class="pill" title="Passport copy">No passport</span>`}
          ${medExpired ? html`<span class="pill bad" title="Medicals">Medical expired</span>` : ''}
          ${warnings ? html`<span class="pill bad" title="Official warnings">${warnings} warning${warnings === 1 ? '' : 's'}</span>` : ''}
          ${status}
          <span class="emp-chev" aria-hidden="true"></span>
        </summary>
        <div class="emp-body">
          <form class="emp-leave" data-api="/api/admin/employees/${e.id}/leave-days" data-ok="Leave days saved for ${e.name}" data-done="reload">
            <label class="fld"><span>Leave days left</span><input name="days" type="number" step="0.01" min="0" max="365" inputmode="decimal" value="${fmtDays(b.left === null ? null : Math.max(0, b.left))}" placeholder="e.g. 15 or 21.75"></label>
            <label class="fld"><span>Next +${fmtDays(MONTHLY_ACCRUAL)} days on</span><input name="next" type="date" min="${addDays(todaySA(), 1)}" max="${addDays(todaySA(), 366)}" value="${b.nextAccrual ?? ''}"></label>
            <button class="btn btn-dark" type="submit">Save</button>
            <div class="emp-leave-meta">
              <small><b>${e.taken}</b> day${e.taken === 1 ? '' : 's'} accepted in ${year}${e.review ? html` · <b>${e.review}</b> in review` : ''}</small>
              ${b.setAt
                ? html`<small class="muted">Set to <b>${fmtDays(b.set)}</b> by ${b.setBy} on ${fmtDateTime(b.setAt)}${b.accrued ? html`, plus <b>${fmtDays(b.accrued)}</b> added monthly` : ''}${b.used ? html`, less <b>${fmtDays(b.used)}</b> day${b.used === 1 ? '' : 's'} of ${counted} leave accepted since` : ''}</small>
                  <small class="muted">${b.nextAccrual ? html`Next <b>+${fmtDays(MONTHLY_ACCRUAL)}</b> on ${fmtDay(b.nextAccrual)}, then on that day every month` : html`<span class="warn-text">No monthly top-up yet: pick the next +${fmtDays(MONTHLY_ACCRUAL)} date and save</span>`}</small>`
                : html`<small class="muted">Not set yet</small>`}
            </div>
          </form>
          ${e.info_updated_at
            ? html`${infoSections(info)}
              <p class="muted emp-upd">Updated by ${e.name.split(' ')[0]} on ${fmtDateTime(e.info_updated_at)}</p>`
            : html`<p class="muted">${e.name.split(' ')[0]} hasn't filled in their personal information yet. They do this under Employee portal &gt; Personal information.</p>`}
          ${docsBlock(e.id, e.name.split(' ')[0], myDocs, true)}
        </div>
      </details>`;
    };

    const filled = rows.filter((r) => r.info_updated_at).length;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a></div>
      <p class="hint">Every Tally Employee login (subcontractors are under <a href="/admin/subcontractors">Subcontractors</a>). Each person fills in their own personal information in the Employee portal; only you (the manager) see it here.
        Click an employee to see their details. Set each employee's <b>Leave days left</b> once, with the date the next ${fmtDays(MONTHLY_ACCRUAL)} days is added: from then on ${fmtDays(MONTHLY_ACCRUAL)} days is added on that day every month, accepted ${counted} leave is taken off, and they see it in their portal. Saving a new number and date starts the count again from there.</p>
      <div class="filters emp-tools">
        <label class="fld grow"><span>Find an employee</span><input type="search" class="emp-find" placeholder="Name or email"></label>
        <span class="muted">${rows.length} employee${rows.length === 1 ? '' : 's'} · ${filled} filled in</span>
        <button type="button" class="btn btn-ghost emp-all" data-open="1">Open all</button>
      </div>
      <div class="emp-list">${rows.length ? rows.map(card) : html`<p class="muted">No users yet.</p>`}</div>
      <script>${raw(`(function(){var i=document.querySelector('.emp-find'),b=document.querySelector('.emp-all');if(!i)return;
i.addEventListener('input',function(){var q=i.value.trim().toLowerCase();document.querySelectorAll('.emp').forEach(function(c){c.hidden=q&&c.dataset.name.indexOf(q)<0})});
b.addEventListener('click',function(){var o=b.dataset.open==='1';document.querySelectorAll('.emp').forEach(function(c){c.open=o});b.dataset.open=o?'0':'1';b.textContent=o?'Close all':'Open all'})})()`)}</script>`;
    return sendPage(reply, adminPage({ title: 'Employees', kicker: 'Manager portal', active: 'manager', user, body, scripts: ['/assets/employee-docs.js'] }));
  });

  app.post<{ Params: { id: string } }>('/api/admin/employees/:id/leave-days', async (req) => {
    const me = requireManager(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw new HttpError(404, 'Employee not found');
    const u = (await query<{ id: string; name: string }>(`SELECT id, name FROM users WHERE id = $1 AND role = 'user'`, [req.params.id])).rows[0];
    if (!u) throw new HttpError(404, 'Employee not found');
    const r = leaveDaysSchema.safeParse(req.body);
    const rawDays = r.success ? String(r.data.days ?? '').trim() : '';
    let days: number | null = null;
    if (rawDays !== '') {
      days = Number(rawDays);
      if (!Number.isFinite(days) || days < 0 || days > 365) throw new HttpError(400, 'Leave days left must be a number from 0 to 365');
      if (Math.abs(days * 100 - Math.round(days * 100)) > 1e-6) throw new HttpError(400, 'Leave days left can have up to two decimals (e.g. 12, 12.5 or 21.75)');
    }
    // The date the next monthly top-up is added (Jandre, 11 Dec 2026): required with a balance, tomorrow up to a year ahead.
    const next = r.success ? (r.data.next ?? '').trim() : '';
    if (days !== null) {
      if (!validIsoDate(next)) throw new HttpError(400, `Pick the date the next ${fmtDays(MONTHLY_ACCRUAL)} days will be added`);
      const today = todaySA();
      if (next <= today || next > addDays(today, 366)) throw new HttpError(400, `The next ${fmtDays(MONTHLY_ACCRUAL)} days date must be after today and within a year`);
    }
    await setLeaveDays(u.id, days, days === null ? null : next, me.name);
    await audit(req, {
      action: 'employee.leave_days',
      summary: `${me.name} set leave days left for ${u.name} to ${days === null ? '(blank)' : `${fmtDays(days)}, +${fmtDays(MONTHLY_ACCRUAL)} monthly from ${next}`}`,
    });
    return { ok: true };
  });
}

