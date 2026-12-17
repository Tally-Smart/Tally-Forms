import type { FastifyInstance } from 'fastify';
import { can, requireCard, requireStaff, type SessionUser } from '../auth.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import type { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { html, jsonForScript, raw } from '../lib/html.js';
import { renderPdf } from '../lib/pdf.js';
import { leaveDocumentHtml, leavePdfName } from '../leave/document.js';
import { publicHolidays } from '../leave/holidays.js';
import { NO_BALANCE, fmtDays, leaveBalances } from '../employees/model.js';
import {
  ADDED_NOTE, BALANCE_TYPES, EDITABLE, leaveEmployee, leaveEmployees, LEAVE_EXCEL_NAME, NOTICE_DAYS, STATUSES, STATUS_TONE, TYPES, cancelLeave, changesText, createLeave, listManagers, joinNames, managersLabel, editLeave, datesText, daysText, decide, decisionSchema,
  emailLeave, fmtDay, managerEditLeave, managerEditSchema, getLeave, isoOf, leaveEvents, leaveWorkbook, newLeaveSchema, reference, todaySA, workingDays, type LeaveMailKind, type LeaveRow, type LeaveStatus, type LeaveType,
} from '../leave/model.js';
import { adminPage, fmtDateTime, icon, statCard } from '../views/layout.js';
import { sendPage, staffPageUser } from '../lib/pages.js';

// Leave: the backend-only leave application form, the list everyone (except technicians) can see,
// and the manager's Accept / Deny.

const PAGE_SIZE = 50;
const SCRIPTS = ['/assets/sigpad.js', '/assets/leave.js'];

export function leavePill(status: LeaveStatus) {
  return html`<span class="pill ${STATUS_TONE[status]}">${STATUSES[status]}</span>`;
}

export const shortFlag = (l: LeaveRow) => (l.short_notice ? html`<span class="pill warn" title="Asked for less than ${NOTICE_DAYS} days before the first day">Short notice</span>` : '');

const VIEWS = {
  in_review: { label: 'In review', statuses: ['in_review'] as LeaveStatus[] },
  accepted: { label: 'Accepted', statuses: ['accepted'] as LeaveStatus[] },
  denied: { label: 'Denied', statuses: ['denied'] as LeaveStatus[] },
  cancelled: { label: 'Cancelled', statuses: ['cancelled'] as LeaveStatus[] },
  all: { label: 'All', statuses: Object.keys(STATUSES) as LeaveStatus[] },
};
type View = keyof typeof VIEWS;

/** Like parse(), but the leave messages are whole sentences, so no field name in front. */
function check<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, r.error.issues[0].message);
  return r.data;
}

/** A leave request is seen only by the employee who applied and by the manager. */
const canSee = (user: SessionUser, l: LeaveRow) => can(user, 'leave') || l.user_id === user.id;

async function pdfFor(l: LeaveRow): Promise<Buffer> {
  return renderPdf(leaveDocumentHtml(l), `${reference(l.number)} · Leave application`);
}

export default async function leaveRoutes(app: FastifyInstance) {
  const logError = (e: unknown, m: string) => app.log.error(e, m);

  /** Email with the PDF attached (or without it, if the PDF can't be made). Never throws. */
  async function notify(l: LeaveRow, kind: LeaveMailKind, changes = ''): Promise<string> {
    let pdf: { name: string; bytes: Buffer } | null = null;
    try {
      pdf = { name: leavePdfName(l), bytes: await pdfFor(l) };
    } catch (e) {
      logError(e, `PDF for ${reference(l.number)} failed`);
    }
    return emailLeave(l, kind, pdf, logError, changes);
  }

  const emailNote = (status: string, who: string) =>
    status === 'sent' ? `Emailed to ${who}.` : status === 'not_configured' ? 'Email is not set up, so nobody was emailed.' : status === 'no_address' ? `No email went out: there is no ${who}.` : `The email to ${who} could not be sent.`;

  // ------------------------------------------------------------------ list
  app.get<{ Querystring: { view?: string; who?: string; type?: string; q?: string; page?: string } }>('/admin/leave', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    // Everyone's leave is for the manager only. Everyone else has their own in the Employee portal.
    if (!can(user, 'leave')) return reply.redirect('/admin/portal');
    const view: View = (req.query.view ?? '') in VIEWS ? (req.query.view as View) : 'in_review';
    const type = (req.query.type ?? '') in TYPES ? (req.query.type as LeaveType) : '';
    const q = (req.query.q ?? '').trim().slice(0, 100);
    const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);

    const params: unknown[] = [VIEWS[view].statuses];
    const where = ['l.status = ANY($1::text[])'];
    if (type) {
      params.push(type);
      where.push(`l.leave_type = $${params.length}`);
    }
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
    if (words.length) {
      params.push(words);
      where.push(`lower(concat_ws(' ', 'lv-' || lpad(l.number::text, 3, '0'), l.employee_name, l.reason, l.manager_note)) ILIKE ALL ($${params.length}::text[])`);
    }
    const w = where.join(' AND ');
    const total = (await query<{ n: number }>(`SELECT count(*)::int AS n FROM leave_requests l WHERE ${w}`, params)).rows[0].n;
    const rows = (
      await query<LeaveRow>(
        `SELECT l.* FROM leave_requests l WHERE ${w}
          ORDER BY (l.status = 'in_review') DESC, l.off_start DESC, l.number DESC
          LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
        params,
      )
    ).rows;
    const year = todaySA().slice(0, 4);
    const c = (
      await query<{ total: number; in_review: number; accepted: number; denied: number; cancelled: number; days_year: number; short_review: number; away_today: number }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status = 'in_review')::int AS in_review,
                count(*) FILTER (WHERE status = 'accepted')::int AS accepted,
                count(*) FILTER (WHERE status = 'denied')::int AS denied,
                count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
                coalesce(sum(days) FILTER (WHERE status = 'accepted' AND extract(year FROM off_start) = $1), 0)::int AS days_year,
                count(*) FILTER (WHERE status = 'in_review' AND short_notice)::int AS short_review,
                count(*) FILTER (WHERE status = 'accepted' AND $2::date BETWEEN off_start AND off_end)::int AS away_today
           FROM leave_requests`,
        [Number(year), todaySA()],
      )
    ).rows[0];
    const viewCount: Record<View, number> = { in_review: c.in_review, accepted: c.accepted, denied: c.denied, cancelled: c.cancelled, all: c.total };
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const qs = (o: Record<string, string>) => `?${new URLSearchParams({ view, type, q, ...o })}`;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a><a class="btn btn-primary" href="/admin/leave/add" title="Add leave for an employee who can't use the portal themselves">${icon('plus')}Add Leave Request</a></div>
      <div class="stats">
        ${statCard({ value: c.in_review, label: 'In review', sub: c.in_review ? 'waiting for you' : 'nothing waiting', part: c.in_review, whole: Math.max(c.total, 1), tone: c.in_review ? 'amber' : 'grey' })}
        ${statCard({ value: c.away_today, label: 'On leave today', sub: c.away_today === 1 ? 'person, accepted leave' : 'people, accepted leave', part: c.away_today, whole: Math.max(c.away_today, 1), tone: 'grey' })}
        ${statCard({ value: c.short_review, label: 'Short notice', sub: c.short_review ? 'in review, under 2 days ahead' : 'none waiting', part: c.short_review, whole: Math.max(c.in_review, 1), tone: c.short_review ? 'red' : 'grey' })}
        ${statCard({ value: c.days_year, label: 'Days accepted', sub: `everyone, in ${year}`, part: c.days_year, whole: Math.max(c.days_year, 1), tone: 'green' })}
      </div>
      <p class="hint">Everyone's leave requests. Only managers see this page: open a request to accept or deny it, and the employee is emailed.
        Everyone, you too, applies and sees their own requests in the <a href="/admin/portal">Employee portal</a>; use Add Leave Request only for someone who can't. Days count weekdays, less public holidays.</p>
      <div class="tabs">${(Object.keys(VIEWS) as View[]).map(
        (v) => html`<a href="${qs({ view: v, page: '1' })}" class="${v === view ? 'on' : ''}">${VIEWS[v].label}<i>${viewCount[v]}</i></a>`,
      )}</div>
      <form class="filters" method="get" action="/admin/leave">
        <input type="hidden" name="view" value="${view}">
        <label class="fld grow"><span>Search</span><input name="q" value="${q}" placeholder="Name, reason, LV-001…"></label>
        <label class="fld"><span>Type</span><select name="type"><option value="">All types</option>${(Object.keys(TYPES) as LeaveType[]).map(
          (k) => html`<option value="${k}"${k === type ? raw(' selected') : ''}>${TYPES[k]}</option>`,
        )}</select></label>
        <button class="btn btn-dark" type="submit">Search</button>
        ${q || type ? html`<a class="btn btn-ghost" href="/admin/leave?view=${view}">Clear</a>` : ''}
        <span class="right"></span>
        <a class="btn btn-ghost" href="/admin/leave/excel" title="Leave report: days per person per year, and every request">${icon('download')}Excel report</a>
      </form>
      <p class="muted">${total} ${total === 1 ? 'request' : 'requests'}${q || type ? ' match' : ''}</p>
      <div class="table-wrap"><table class="grid leave">
        <thead><tr><th>Ref</th><th>Employee</th><th>Type</th><th>Leave dates</th><th>Days</th><th>Applied</th><th>Status</th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map(
                (l) => html`<tr data-href="/admin/leave/${l.id}">
                  <td><a class="ref" href="/admin/leave/${l.id}">${reference(l.number)}</a></td>
                  <td><b>${l.employee_name}</b>${l.user_id === user.id ? html` <span class="pill">You</span>` : ''}</td>
                  <td>${TYPES[l.leave_type]}</td>
                  <td class="nowrap">${datesText(l)}</td>
                  <td>${l.days}</td>
                  <td class="nowrap">${fmtDateTime(l.created_at)}</td>
                  <td class="nowrap">${leavePill(l.status)} ${shortFlag(l)}</td></tr>`,
              )
            : html`<tr><td colspan="7" class="empty">No ${view === 'all' ? '' : VIEWS[view].label.toLowerCase() + ' '}leave requests${q || type ? ' match your search' : ' yet'}.</td></tr>`
        }</tbody></table></div>
      ${pages > 1 ? html`<div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="${qs({ page: String(page - 1) })}">← Previous</a>` : ''}<span>Page ${page} of ${pages}</span>${page < pages ? html`<a class="btn btn-ghost" href="${qs({ page: String(page + 1) })}">Next →</a>` : ''}</div>` : ''}`;
    return sendPage(reply, adminPage({ title: 'Leave requests', kicker: 'Manager portal', active: 'manager', user, body, scripts: SCRIPTS }));
  });

  // ------------------------------------------------------------------ the form
  app.get('/admin/leave/new', async (_req, reply) => reply.redirect('/admin/portal/leave/new'));

  /** The leave form: blank for a new request, or filled in with one of the employee's own requests to edit. */
  /** asManager: the manager corrects someone's request (no signature; status kept; the employee is emailed). */
  /** employees: a Manager or Portal Admin adds a request for one of these employees and signs on their behalf. */
  async function leaveForm(user: SessionUser, l: LeaveRow | null, asManager = false, employees: Awaited<ReturnType<typeof leaveEmployees>> | null = null) {
    const adding = !l && !!employees;
    const today = todaySA();
    const y = Number(today.slice(0, 4));
    const holidays = [y - 1, y, y + 1, y + 2].flatMap((yr) => publicHolidays(yr));
    const mgr = joinNames((await listManagers('leave')).map((m) => m.name), 'the manager');
    const v = l ? { type: l.leave_type, start: isoOf(l.start_date), end: isoOf(l.end_date), reason: l.reason } : { type: '', start: '', end: '', reason: '' };
    const back = l ? `/admin/leave/${l.id}` : adding ? '/admin/leave' : '/admin/portal';
    const first = l ? l.employee_name.split(' ')[0] : '';
    const banner = adding
      ? html`<p class="hint">For an employee who can't use the portal. Pick them below and fill in the leave for them; you sign on their behalf.
          It is saved under their name and shows in their Employee portal, with History saying you added it.</p>`
      : !l
      ? ''
      : asManager
        ? html`<p class="hint">Correct ${l.employee_name}'s request, for example a wrong date. It stays <b>${STATUSES[l.status].toLowerCase()}</b>, the days are counted again, ${first} is emailed and History shows what you changed.${l.status === 'accepted' ? ' Leave days left follows the new number of days.' : ''}</p>`
        : l.status !== 'in_review'
          ? html`<p class="warn-text">This request is <b>${STATUSES[l.status].toLowerCase()}</b>. When you save your changes it goes back to <b>In review</b> and ${mgr.includes(' and ') ? `one of ${mgr}` : mgr} must ${l.status === 'accepted' ? 'accept it again' : 'decide on it again'}.${l.status === 'accepted' ? ' Until then it does not count as accepted leave.' : ''}</p>`
          : '';
    const api = adding ? '/api/admin/leave/add' : !l ? '/api/admin/leave' : asManager ? `/api/admin/leave/${l.id}/manager-edit` : `/api/admin/leave/${l.id}/edit`;
    return html`
      <div class="toolbar"><a class="btn btn-ghost" href="${back}">← ${l ? reference(l.number) : adding ? 'Leave requests' : 'Employee portal'}</a></div>
      ${banner}
      <form class="leave-form" data-api="${api}" data-custom data-today="${today}" data-notice="${NOTICE_DAYS}" data-holidays="${JSON.stringify(holidays)}" data-done="/admin/leave/{id}"${l ? raw(asManager ? ' data-edit data-manager' : ' data-edit') : adding ? raw(' data-add') : ''}>
        <section class="card">
          <h2>Leave information</h2>
          <div class="stack-form wide">
            ${asManager && l ? html`<label class="fld"><span>Employee name</span><input value="${l.employee_name}" readonly tabindex="-1" class="ro"></label>` : ''}
            ${adding
              ? html`<div class="fld"><span>Employee</span><span class="combo"><input class="emp-search" required maxlength="200" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="lv-emp-menu" placeholder="Type part of the employee's name"><div class="combo-menu" id="lv-emp-menu" role="listbox" hidden data-employees="${jsonForScript(employees!.map((e) => ({ id: e.id, name: e.name, sub: [e.job_title, e.email].filter(Boolean).join(' · ') })))}"></div></span>
                  <input type="hidden" name="user_id"><small class="muted emp-hint">Pick from the list. ${employees!.length} ${employees!.length === 1 ? 'employee' : 'employees'} (service providers are not listed).</small></div>`
              : ''}
            <div class="fld"><span>Type of absence requested</span>
              <div class="leave-types">${(Object.keys(TYPES) as LeaveType[]).map(
                (t) => html`<label class="ltype"><input type="radio" name="leave_type" value="${t}" required${t === v.type ? raw(' checked') : ''}><span>${TYPES[t]}${t === 'other' ? '*' : ''}</span></label>`,
              )}</div></div>
            <div class="row2">
              <label class="fld"><span>First day of leave</span><input type="date" name="start_date" value="${v.start}" required><small class="muted">The first day ${adding ? 'they are' : 'you are'} on leave.</small></label>
              <label class="fld"><span>Last day of leave</span><input type="date" name="end_date" value="${v.end}" required><small class="muted">The last day ${adding ? 'they are' : 'you are'} on leave. For one day, pick the same date.</small></label>
            </div>
            <div class="fld"><span>No. of days</span><div class="days-out" aria-live="polite"><b data-days>—</b> <small class="muted off-out"></small></div>
              <small class="muted">Counted automatically: the working days from the first to the last day of leave, both included (Monday to Friday, less South African public holidays).</small>
              <small class="muted hol-out" hidden></small></div>
            ${adding ? '' : html`<p class="warn-text notice-warn" hidden>Leave other than sick leave must be asked for at least ${NOTICE_DAYS} days before the first day. You can still apply, but ${mgr} will see it was short notice.</p>`}
            <label class="fld"><span>Reason for absence<b class="reason-req" hidden> (required for Other)</b></span><textarea name="reason" rows="4" maxlength="3000" placeholder="Optional, except for Other">${v.reason}</textarea></label>
          </div>
          ${adding ? '' : html`<p class="hint"><i>You must submit requests for absences, other than sick leave, two days prior to the first day you will be absent.</i></p>`}
        </section>
        ${asManager && l
          ? html`<section class="card">
              <h2>Note to ${first} (optional)</h2>
              <label class="fld"><span>Why it was changed</span><textarea name="note" rows="3" maxlength="3000" placeholder="e.g. Corrected the last day: you are back on Monday 11 January"></textarea></label>
              <p class="muted">${first}'s signature stays as it was. The note goes in the email and in History.</p>
            </section>`
          : html`<section class="card">
          <h2>${adding ? 'Your signature, on behalf of the employee' : 'Employee signature'}</h2>
          ${l ? html`<p class="muted">Please sign again to confirm the changed request.</p>` : adding ? html`<p class="muted">The PDF and the request show it was signed by ${user.name} on the employee's behalf.</p>` : ''}
          <div class="lsig" data-name="signature">
            <div class="lsig-tools"><div class="seg"><button type="button" class="on" data-m="draw">Draw</button><button type="button" data-m="type">Type</button></div><button type="button" class="btn btn-ghost btn-sm lsig-clear">Clear</button></div>
            <div class="lsig-pad"><canvas aria-label="Signature drawing area"></canvas><input class="lsig-typed" type="text" maxlength="120" placeholder="${adding ? 'Type your own full name' : 'Type your full name'}" aria-label="Typed signature"><span class="lsig-ph">Sign here with your finger, stylus or mouse</span><span class="lsig-line"></span></div>
          </div>
          <p class="muted">Date: <b>${fmtDay(today)}</b></p>
        </section>`}
        ${adding
          ? html`<section class="card">
              <h2>Decision</h2>
              <label class="tk-np-check"><input type="checkbox" name="accept_now"><span>Accept it straight away<small class="muted">The employee is emailed that it was accepted. Leave it unticked to accept or deny it later, like any other request.</small></span></label>
            </section>`
          : ''}
        <p class="form-msg"></p>
        <div class="review-actions"><a class="btn btn-ghost" href="${back}">Cancel</a><button class="btn btn-primary" type="submit">${asManager ? `Save correction and email ${first}` : l ? 'Save changes and send for approval' : adding ? 'Add leave request' : 'Submit leave request'}</button></div>
      </form>`;
  }

  app.get<{ Params: { id: string } }>('/admin/leave/:id/edit', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!can(user, 'leave')) return reply.redirect(`/admin/portal/leave/${encodeURIComponent(req.params.id)}/edit`);
    const l = await getLeave(req.params.id);
    if (!l) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/leave">Leave requests</a></p>');
    if (l.status === 'cancelled') return reply.redirect(`/admin/leave/${l.id}`);
    return sendPage(reply, adminPage({ title: `Correct ${reference(l.number)} · ${l.employee_name}`, kicker: 'Leave requests', active: 'manager', user, body: await leaveForm(user, l, true), scripts: SCRIPTS }));
  });

  // A Manager or Portal Admin adds leave for an employee who can't use the portal (Jandre, 17 Dec 2026).
  app.get('/admin/leave/add', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!can(user, 'leave')) return reply.redirect('/admin/portal/leave/new');
    const body = await leaveForm(user, null, false, await leaveEmployees());
    return sendPage(reply, adminPage({ title: 'Add leave request', kicker: 'Leave requests', active: 'manager', user, body, scripts: SCRIPTS }));
  });

  app.get('/admin/portal/leave/new', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    return sendPage(reply, adminPage({ title: 'Apply for leave', kicker: 'Employee portal', active: 'portal', user, body: await leaveForm(user, null), scripts: SCRIPTS }));
  });

  app.get<{ Params: { id: string } }>('/admin/portal/leave/:id/edit', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const l = await getLeave(req.params.id);
    if (!l || l.user_id !== user.id) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/portal">Employee portal</a></p>');
    if (!EDITABLE.includes(l.status)) return reply.redirect(`/admin/leave/${l.id}`);
    return sendPage(reply, adminPage({ title: `Edit ${reference(l.number)}`, kicker: 'Employee portal', active: 'portal', user, body: await leaveForm(user, l), scripts: SCRIPTS }));
  });

  // ------------------------------------------------------------------ Excel report
  app.get('/admin/leave/excel', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!can(user, 'leave')) return reply.redirect('/admin/portal');
    const buf = Buffer.from(await (await leaveWorkbook()).xlsx.writeBuffer());
    await audit(req, { action: 'leave.excel', summary: `${user.name} downloaded the leave Excel report` });
    return reply
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="${LEAVE_EXCEL_NAME}"`)
      .header('cache-control', 'no-store')
      .send(buf);
  });

  // ------------------------------------------------------------------ one request
  app.get<{ Params: { id: string } }>('/admin/leave/:id', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const l = await getLeave(req.params.id);
    if (!l || !canSee(user, l)) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/portal">Employee portal</a></p>');
    const events = await leaveEvents(l.id);
    const hols = workingDays(isoOf(l.off_start), isoOf(l.off_end)).holidays;
    const bal = can(user, 'leave') && l.user_id ? (await leaveBalances([l.user_id], BALANCE_TYPES)).get(l.user_id) ?? NO_BALANCE : NO_BALANCE;
    const counts = BALANCE_TYPES.includes(l.leave_type);
    const net = l.days - Number(l.balance_offset || 0);
    const ref = reference(l.number);
    const mine = l.user_id === user.id;
    const managers = await listManagers('leave');
    const mgrNames = joinNames(managers.map((m) => m.name));

    const decisionCard =
      can(user, 'leave') && l.status !== 'cancelled'
        ? html`<form data-api="/api/admin/leave/${l.id}/decision" data-done="/admin/leave" class="stack-form decision">
            ${l.status !== 'in_review' ? html`<p class="hint">Already ${STATUSES[l.status].toLowerCase()}. You can change the decision; ${l.employee_name.split(' ')[0]} is emailed again.</p>` : ''}
            <label class="fld"><span>Note to ${l.employee_name.split(' ')[0]} (optional)</span><textarea name="note" rows="4" maxlength="3000" placeholder="e.g. Enjoy the break, or why it can't be approved">${l.manager_note}</textarea></label>
            <p class="form-msg"></p>
            <div class="decide-btns">
              <button class="btn btn-ok" type="submit" data-api="/api/admin/leave/${l.id}/decision?status=accepted" data-confirm="Accept ${ref} for ${l.employee_name}? They will be emailed." data-done="/admin/leave" data-ok="Leave accepted">Accept</button>
              <button class="btn btn-danger" type="submit" data-api="/api/admin/leave/${l.id}/decision?status=denied" data-confirm="Deny ${ref} for ${l.employee_name}? They will be emailed." data-done="/admin/leave" data-ok="Leave denied">Deny</button>
            </div>
          </form>`
        : html`<div class="track-view">
            <div><span>Status</span>${leavePill(l.status)}</div>
            ${l.decided_by_name && l.status !== 'cancelled' ? html`<div><span>Decided by</span><b>${l.decided_by_name}</b><small class="muted">${fmtDateTime(l.decided_at)}</small></div>` : ''}
            ${l.manager_note ? html`<div><span>Manager note</span><p class="pre">${l.manager_note}</p></div>` : ''}
            <p class="hint">${l.status === 'in_review' ? `Only ${managers.length > 1 ? `a manager (${mgrNames})` : `the manager${managers.length ? ` (${mgrNames})` : ''}`} can accept or deny leave.` : l.status === 'cancelled' ? 'This request was cancelled.' : mine ? 'Only the manager can change the decision. You can still edit the request: it goes back to In review for approval.' : 'Only the manager can change this.'}</p>
          </div>`;

    const sig = l.signature.type === 'drawn' ? html`<img class="sig-img" src="${l.signature.image}" alt="Signature">` : html`<span class="sig-typed">${l.signature.text}</span>`;

    const body = html`
      <div class="toolbar">
        ${can(user, 'leave') ? html`<a class="btn btn-ghost" href="/admin/leave">← Leave requests</a>` : html`<a class="btn btn-ghost" href="/admin/portal">← Employee portal</a>`}
        <span class="grow"></span>
        <a class="btn btn-ghost" href="/admin/leave/${l.id}/pdf" target="_blank" rel="noopener">${icon('download')}PDF</a>
        ${can(user, 'leave') && l.status !== 'cancelled' ? html`<a class="btn btn-ghost" href="/admin/leave/${l.id}/edit" title="Correct this request (dates, type, reason). ${l.employee_name.split(' ')[0]} is emailed.">${icon('edit')}Edit</a>` : ''}
        ${mine && !can(user, 'leave') && EDITABLE.includes(l.status) ? html`<a class="btn btn-ghost" href="/admin/portal/leave/${l.id}/edit" title="${l.status === 'in_review' ? 'Change this request' : `Change this request: it goes back to In review and ${managers.length > 1 ? `a manager (${mgrNames})` : mgrNames} must approve it again`}">${icon('edit')}Edit request</a>` : ''}
        ${mine && l.status === 'in_review' ? html`<button class="btn btn-danger" data-api="/api/admin/leave/${l.id}/cancel" data-confirm="Cancel your leave request ${ref}? ${managers.length ? mgrNames : 'The manager'} ${managers.length > 1 ? 'are' : 'is'} told by email." data-done="reload" data-ok="Leave request cancelled">Cancel request</button>` : ''}
      </div>
      <div class="sugg-cols">
        <div>
          <div class="info">
            <div><span>Employee</span><b>${l.employee_name}</b><small>${l.employee_email}</small>${l.added_by_name ? html`<small class="muted">Added by ${l.added_by_name}</small>` : ''}</div>
            <div><span>Type</span><b>${TYPES[l.leave_type]}</b></div>
            <div><span>Days</span><b>${daysText(l.days)}</b>${l.short_notice ? html`<small>${shortFlag(l)}</small>` : ''}${can(user, 'leave') ? html`<small>${bal.left === null ? html`Leave days left not set (<a href="/admin/employees">Employees</a>)` : html`${fmtDays(bal.left)} leave days left${counts && l.status === 'in_review' ? `, ${fmtDays(bal.left - net)} if accepted` : ''} (<a href="/admin/employees">Employees</a>)`}</small>` : ''}</div>
          </div>
          <section class="card">
            <h2>Leave information</h2>
            <dl class="kv">
              <dt>First day of leave</dt><dd>${fmtDay(l.date_rule === 'between' ? l.off_start : l.start_date)}</dd>
              <dt>Last day of leave</dt><dd>${fmtDay(l.date_rule === 'between' ? l.off_end : l.end_date)}</dd>
              <dt>No. of days</dt><dd>${daysText(l.days)} <small class="muted">(weekdays, less public holidays)</small>${counts ? (can(user, 'leave') && l.status === 'in_review' && Number(l.balance_offset) ? html`<small class="muted hol-list">${fmtDays(l.balance_offset)} of these days were already allowed for in Leave days left before it was changed, so only the difference comes off when accepted.</small>` : '') : html`<small class="muted">${TYPES[l.leave_type]} leave doesn't come off Leave days left.</small>`}${hols.length ? html`<small class="muted hol-list">Public holidays not counted: ${hols.map((h) => `${fmtDay(h.date)} (${h.name})`).join(', ')}</small>` : ''}</dd>
              <dt>Reason</dt><dd class="pre">${l.reason || html`<span class="muted">No reason given</span>`}</dd>
              <dt>Applied</dt><dd>${fmtDateTime(l.created_at)}${l.short_notice ? html` <small class="warn-text">Less than ${NOTICE_DAYS} days before ${fmtDay(isoOf(l.off_start))}</small>` : ''}</dd>
            </dl>
          </section>
          <section class="card">
            <h2>${l.added_by_name ? 'Signature, on behalf of the employee' : 'Employee signature'}</h2>
            <div class="sig-view">${sig}</div>
            <p class="muted">${l.added_by_name ? `Signed by ${l.added_by_name} on behalf of ${l.employee_name}` : `Signed by ${l.employee_name}`} on ${fmtDay(l.created_at)}</p>
          </section>
        </div>
        <aside>
          <section class="card tracker">
            <div class="card-h"><h2>${can(user, 'leave') && l.status !== 'cancelled' ? 'Your decision' : 'Decision'}</h2><span class="right">${leavePill(l.status)}</span></div>
            ${decisionCard}
          </section>
          <section class="card">
            <h2>History</h2>
            <ol class="history">${events.map(
              (e) => html`<li><span class="dot tone-${STATUS_TONE[e.status] || 'grey'}"></span><div><b>${e.user_name === 'System' ? 'Updated' : e.status === 'in_review' ? (e.note.startsWith('Changed:') ? 'Edited' : e.note.startsWith(ADDED_NOTE) ? 'Added for the employee' : 'Applied') : e.note.startsWith('Changed by the manager') ? 'Corrected by the manager' : STATUSES[e.status]}</b> <small class="muted">${e.user_name} · ${fmtDateTime(e.at)}</small>
                ${e.note && e.note !== 'Applied' ? html`<small class="h-note pre">${e.note}</small>` : ''}</div></li>`,
            )}</ol>
          </section>
        </aside>
      </div>`;
    return sendPage(reply, adminPage({ title: `${ref} · ${l.employee_name}`, kicker: can(user, 'leave') ? 'Leave requests' : 'Employee portal', active: can(user, 'leave') ? 'manager' : 'portal', user, body, scripts: SCRIPTS }));
  });

  app.get<{ Params: { id: string } }>('/admin/leave/:id/pdf', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const l = await getLeave(req.params.id);
    if (!l || !canSee(user, l)) return reply.status(404).send('Not found');
    const pdf = await pdfFor(l);
    return reply
      .type('application/pdf')
      .header('content-disposition', `inline; filename="${leavePdfName(l)}"`)
      .header('cache-control', 'no-store')
      .send(pdf);
  });

  // ------------------------------------------------------------------ API
  app.post('/api/admin/leave', async (req) => {
    const user = requireStaff(req);
    const body = check(newLeaveSchema, req.body);
    const l = await createLeave(body, user);
    const mail = await notify(l, 'new');
    const managers = await listManagers('leave');
    await audit(req, {
      action: 'leave.create',
      summary: `${user.name} applied for ${TYPES[l.leave_type].toLowerCase()} leave ${reference(l.number)}: ${datesText(l)} (${daysText(l.days)})${l.short_notice ? ', short notice' : ''}. Manager email: ${mail}`,
    });
    return { ok: true, id: l.id, reference: reference(l.number), email: mail, message: emailNote(mail, managersLabel(managers, 'manager')) };
  });

  app.post('/api/admin/leave/add', async (req) => {
    const user = requireCard(req, 'leave');
    const raw = (req.body ?? {}) as { user_id?: unknown; accept_now?: unknown };
    const emp = await leaveEmployee(String(raw.user_id ?? ''));
    if (!emp) throw new HttpError(400, 'Pick the employee from the list');
    const body = check(newLeaveSchema, req.body);
    let l = await createLeave(body, emp, { name: user.name });
    const acceptNow = raw.accept_now === true;
    if (acceptNow) l = await decide(l, { status: 'accepted', note: '' }, user.name);
    const mail = await notify(l, acceptNow ? 'decided' : 'new');
    const managers = await listManagers('leave');
    await audit(req, {
      action: 'leave.add',
      summary: `${user.name} added ${TYPES[l.leave_type].toLowerCase()} leave ${reference(l.number)} for ${emp.name}: ${datesText(l)} (${daysText(l.days)})${acceptNow ? ', accepted straight away' : ''}. ${acceptNow ? 'Employee' : 'Manager'} email: ${mail}`,
    });
    return { ok: true, id: l.id, reference: reference(l.number), email: mail, message: emailNote(mail, acceptNow ? emp.name : managersLabel(managers, 'manager')) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/leave/:id/edit', async (req) => {
    const user = requireStaff(req);
    const l = await getLeave(req.params.id);
    if (!l) throw new HttpError(404, 'Leave request not found');
    if (l.user_id !== user.id) throw new HttpError(403, 'You can only change your own leave requests');
    if (!EDITABLE.includes(l.status)) throw new HttpError(400, 'This request was cancelled, so it can\'t be changed. Apply again instead.');
    const body = check(newLeaveSchema, req.body);
    const done = await editLeave(l, body, user);
    const mail = await notify(done, 'edited');
    const managers = await listManagers('leave');
    await audit(req, {
      action: 'leave.edit',
      summary: `${user.name} changed leave request ${reference(l.number)} (was ${STATUSES[l.status].toLowerCase()}): now ${TYPES[done.leave_type].toLowerCase()}, ${datesText(done)} (${daysText(done.days)}), back in review. Manager email: ${mail}`,
    });
    return { ok: true, id: done.id, reference: reference(done.number), email: mail, message: emailNote(mail, managersLabel(managers, 'manager')) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/leave/:id/manager-edit', async (req) => {
    const user = requireCard(req, 'leave');
    const l = await getLeave(req.params.id);
    if (!l) throw new HttpError(404, 'Leave request not found');
    if (l.status === 'cancelled') throw new HttpError(400, 'This request was cancelled, so it can\'t be changed');
    const body = check(managerEditSchema, req.body);
    const done = await managerEditLeave(l, body, user.name);
    const changes = changesText(l, body, done.days, 'Nothing changed') + (body.note ? `\n${body.note}` : '');
    const mail = await notify(done, 'manager_edited', changes);
    await audit(req, {
      action: 'leave.manager_edit',
      summary: `${user.name} corrected leave ${reference(l.number)} for ${l.employee_name}: ${changesText(l, body, done.days, 'nothing changed')} (still ${STATUSES[done.status].toLowerCase()}). Employee email: ${mail}`,
    });
    return { ok: true, id: done.id, reference: reference(done.number), email: mail, message: emailNote(mail, l.employee_name) };
  });

  app.post<{ Params: { id: string }; Querystring: { status?: string } }>('/api/admin/leave/:id/decision', async (req) => {
    const user = requireCard(req, 'leave');
    const l = await getLeave(req.params.id);
    if (!l) throw new HttpError(404, 'Leave request not found');
    if (l.status === 'cancelled') throw new HttpError(400, 'This request was cancelled by the employee');
    const next = check(decisionSchema, { ...(req.body as object), status: req.query.status ?? (req.body as { status?: string })?.status });
    if (next.status === l.status && next.note === (l.manager_note ?? '')) throw new HttpError(409, `This request is already ${STATUSES[l.status].toLowerCase()}${next.note ? ' with that note' : ''}. Nothing was changed.`);
    const done = await decide(l, next, user.name);
    const mail = await notify(done, 'decided');
    await audit(req, { action: 'leave.decision', summary: `${STATUSES[done.status]} leave ${reference(l.number)} for ${l.employee_name} (${datesText(l)}). Employee email: ${mail}` });
    return { ok: true, status: done.status, email: mail, message: emailNote(mail, l.employee_name) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/leave/:id/cancel', async (req) => {
    const user = requireStaff(req);
    const l = await getLeave(req.params.id);
    if (!l) throw new HttpError(404, 'Leave request not found');
    if (l.user_id !== user.id) throw new HttpError(403, 'You can only cancel your own leave requests');
    if (l.status !== 'in_review') throw new HttpError(400, `This request is already ${STATUSES[l.status].toLowerCase()}, so it can't be cancelled. Ask the manager.`);
    const done = await cancelLeave(l, user.name);
    const mail = await notify(done, 'cancelled');
    await audit(req, { action: 'leave.cancel', summary: `${user.name} cancelled leave request ${reference(l.number)}. Manager email: ${mail}` });
    return { ok: true };
  });
}
