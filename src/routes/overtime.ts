import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import { can, requireCard, requireStaff, type SessionUser } from '../auth.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, jsonForScript } from '../lib/html.js';
import { projectChoices, talqFor } from '../card-slips/model.js';
import { renderPdf } from '../lib/pdf.js';
import { publicHolidays } from '../leave/holidays.js';
import { addDays, listManagers, joinNames, managersLabel, fmtDay, todaySA } from '../leave/model.js';
import { overtimeDocumentHtml, overtimePdfName } from '../overtime/document.js';
import {
  AHEAD_DAYS, MAX_DAYS, OVERTIME_EXCEL_NAME, LIST_SELECT, STATUSES, STATUS_TONE, byRate, cancelOvertime, createOvertime, datesText, daysCountText, decide, decisionSchema,
  emailOvertime, fmtHours, getOvertime, newOvertimeSchema, overtimeDays, overtimeEvents, overtimeWorkbook, projectText, rateText, reference,
  type OvertimeMailKind, type OvertimeRow, type OvertimeStatus,
} from '../overtime/model.js';
import { adminPage, fmtDateTime, icon, statCard } from '../views/layout.js';
import { leavePill } from './leave.js';
import { sendPage, staffPageUser } from '../lib/pages.js';

// Overtime: the Employee portal form, the manager's list, and the manager's Accept / Deny.
// A request is seen only by the employee who asked and by the manager.

const PAGE_SIZE = 50;
const SCRIPTS = ['/assets/sigpad.js', '/assets/project-combo.js', '/assets/overtime.js'];

function check<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, r.error.issues[0].message);
  return r.data;
}

const canSee = (user: SessionUser, o: OvertimeRow) => can(user, 'overtime') || o.user_id === user.id;

const VIEWS = {
  in_review: { label: 'In review', statuses: ['in_review'] as OvertimeStatus[] },
  accepted: { label: 'Accepted', statuses: ['accepted'] as OvertimeStatus[] },
  denied: { label: 'Denied', statuses: ['denied'] as OvertimeStatus[] },
  cancelled: { label: 'Cancelled', statuses: ['cancelled'] as OvertimeStatus[] },
  all: { label: 'All', statuses: Object.keys(STATUSES) as OvertimeStatus[] },
};
type View = keyof typeof VIEWS;

/** One row of the days table on the form. The script copies it for each extra day. */
const dayRow = (date = '', min = '', max = '') => html`<tr class="ot-day">
  <td data-l="Date"><input type="date" name="date" value="${date}" min="${min}" max="${max}" required></td>
  <td data-l="Start"><input type="time" name="start" required></td>
  <td data-l="End"><input type="time" name="end" required></td>
  <td data-l="Break (min)"><input type="number" name="break_minutes" min="0" max="600" step="5" value="0" inputmode="numeric"></td>
  <td data-l="Hours" class="ot-h"><b>—</b></td>
  <td data-l="Rate" class="ot-r"><span class="muted">—</span></td>
  <td class="ot-x"><button type="button" class="link danger ot-del" title="Remove this day" aria-label="Remove this day">✕</button></td>
</tr>`;

export default async function overtimeRoutes(app: FastifyInstance) {
  const logError = (e: unknown, m: string) => app.log.error(e, m);

  async function notify(o: OvertimeRow, kind: OvertimeMailKind): Promise<string> {
    const days = await overtimeDays(o.id);
    let pdf: { name: string; bytes: Buffer } | null = null;
    try {
      pdf = { name: overtimePdfName(o), bytes: await renderPdf(overtimeDocumentHtml(o, days), `${reference(o.number)} · Overtime request`) };
    } catch (e) {
      logError(e, `PDF for ${reference(o.number)} failed`);
    }
    return emailOvertime(o, days, kind, pdf, logError);
  }

  const emailNote = (status: string, who: string) =>
    status === 'sent' ? `Emailed to ${who}.` : status === 'not_configured' ? 'Email is not set up, so nobody was emailed.' : status === 'no_address' ? `No email went out: there is no ${who}.` : `The email to ${who} could not be sent.`;

  // ------------------------------------------------------------------ manager list
  app.get<{ Querystring: { view?: string; q?: string; page?: string } }>('/admin/overtime', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!can(user, 'overtime')) return reply.redirect('/admin/portal');
    const view: View = (req.query.view ?? '') in VIEWS ? (req.query.view as View) : 'in_review';
    const q = (req.query.q ?? '').trim().slice(0, 100);
    const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);

    const params: unknown[] = [VIEWS[view].statuses];
    const where = ['o.status = ANY($1::text[])'];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
    if (words.length) {
      params.push(words);
      where.push(`lower(concat_ws(' ', 'ot-' || lpad(o.number::text, 3, '0'), o.employee_name, o.project, o.job_ref, o.work_done, o.manager_note)) ILIKE ALL ($${params.length}::text[])`);
    }
    const w = where.join(' AND ');
    const total = (await query<{ n: number }>(`SELECT count(*)::int AS n FROM overtime_requests o WHERE ${w}`, params)).rows[0].n;
    const rows = (
      await query<OvertimeRow>(
        `SELECT ${LIST_SELECT} WHERE ${w} ORDER BY (o.status = 'in_review') DESC, d.last_date DESC NULLS LAST, o.number DESC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
        params,
      )
    ).rows;
    const month = todaySA().slice(0, 7);
    const c = (
      await query<{ total: number; in_review: number; accepted: number; denied: number; cancelled: number; review_min: number; month_min: number; people_month: number }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status = 'in_review')::int AS in_review,
                count(*) FILTER (WHERE status = 'accepted')::int AS accepted,
                count(*) FILTER (WHERE status = 'denied')::int AS denied,
                count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
                coalesce(sum(minutes) FILTER (WHERE status = 'in_review'), 0)::int AS review_min,
                (SELECT coalesce(sum(d.minutes), 0)::int FROM overtime_days d JOIN overtime_requests r ON r.id = d.overtime_id
                  WHERE r.status = 'accepted' AND to_char(d.work_date, 'YYYY-MM') = $1) AS month_min,
                (SELECT count(DISTINCT r.employee_name)::int FROM overtime_days d JOIN overtime_requests r ON r.id = d.overtime_id
                  WHERE r.status = 'accepted' AND to_char(d.work_date, 'YYYY-MM') = $1) AS people_month
           FROM overtime_requests`,
        [month],
      )
    ).rows[0];
    const monthName = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-ZA', { month: 'long', timeZone: 'UTC' });
    const viewCount: Record<View, number> = { in_review: c.in_review, accepted: c.accepted, denied: c.denied, cancelled: c.cancelled, all: c.total };
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const qs = (o: Record<string, string>) => `?${new URLSearchParams({ view, q, ...o })}`;
    const hrs = (m: number) => Math.round((m / 60) * 10) / 10;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a></div>
      <div class="stats">
        ${statCard({ value: c.in_review, label: 'In review', sub: c.in_review ? `${fmtHours(c.review_min)} waiting for you` : 'nothing waiting', part: c.in_review, whole: Math.max(c.total, 1), tone: c.in_review ? 'amber' : 'grey' })}
        ${statCard({ value: hrs(c.month_min), label: 'Hours accepted', sub: `everyone, for ${monthName}`, part: 1, whole: 1, tone: c.month_min ? 'green' : 'grey' })}
        ${statCard({ value: c.people_month, label: 'People', sub: `with accepted overtime in ${monthName}`, part: c.people_month, whole: Math.max(c.people_month, 1), tone: 'grey' })}
        ${statCard({ value: c.accepted, label: 'Accepted', sub: 'requests, all time', part: c.accepted, whole: Math.max(c.total, 1), tone: 'green' })}
      </div>
      <p class="hint">Everyone's overtime requests. Only managers see this page: open a request to accept or deny it, and the employee is emailed.
        Everyone, you too, asks for overtime in the <a href="/admin/portal">Employee portal</a>.</p>
      <div class="tabs">${(Object.keys(VIEWS) as View[]).map(
        (v) => html`<a href="${qs({ view: v, page: '1' })}" class="${v === view ? 'on' : ''}">${VIEWS[v].label}<i>${viewCount[v]}</i></a>`,
      )}</div>
      <form class="filters" method="get" action="/admin/overtime">
        <input type="hidden" name="view" value="${view}">
        <label class="fld grow"><span>Search</span><input name="q" value="${q}" placeholder="Name, project, job number, OT-001…"></label>
        <button class="btn btn-dark" type="submit">Search</button>
        ${q ? html`<a class="btn btn-ghost" href="/admin/overtime?view=${view}">Clear</a>` : ''}
        <span class="right"></span>
        <a class="btn btn-ghost" href="/admin/overtime/excel" title="Overtime report: hours per person per month, every request and every day">${icon('download')}Excel report</a>
      </form>
      <p class="muted">${total} ${total === 1 ? 'request' : 'requests'}${q ? ' match' : ''}</p>
      <div class="table-wrap"><table class="grid leave">
        <thead><tr><th>Ref</th><th>Employee</th><th>Project / job</th><th>Dates</th><th>Hours</th><th>Submitted</th><th>Status</th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map(
                (o) => html`<tr data-href="/admin/overtime/${o.id}">
                  <td><a class="ref" href="/admin/overtime/${o.id}">${reference(o.number)}</a></td>
                  <td><b>${o.employee_name}</b>${o.user_id === user.id ? html` <span class="pill">You</span>` : ''}</td>
                  <td>${projectText(o)}</td>
                  <td class="nowrap">${datesText(o)}${(o.day_count ?? 0) > 1 ? html` <small class="muted">(${daysCountText(o.day_count)})</small>` : ''}</td>
                  <td class="nowrap">${fmtHours(o.minutes)}</td>
                  <td class="nowrap">${fmtDateTime(o.created_at)}</td>
                  <td class="nowrap">${leavePill(o.status)}</td></tr>`,
              )
            : html`<tr><td colspan="7" class="empty">No ${view === 'all' ? '' : VIEWS[view].label.toLowerCase() + ' '}overtime requests${q ? ' match your search' : ' yet'}.</td></tr>`
        }</tbody></table></div>
      ${pages > 1 ? html`<div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="${qs({ page: String(page - 1) })}">← Previous</a>` : ''}<span>Page ${page} of ${pages}</span>${page < pages ? html`<a class="btn btn-ghost" href="${qs({ page: String(page + 1) })}">Next →</a>` : ''}</div>` : ''}`;
    return sendPage(reply, adminPage({ title: 'Overtime requests', kicker: 'Manager portal', active: 'manager', user, body }));
  });

  // ------------------------------------------------------------------ the form
  app.get('/admin/overtime/new', async (_req, reply) => reply.redirect('/admin/portal/overtime/new'));

  app.get('/admin/portal/overtime/new', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const today = todaySA();
    const y = Number(today.slice(0, 4));
    const holidays = [y - 1, y, y + 1, y + 2].flatMap((yr) => publicHolidays(yr));
    const managers = await listManagers('overtime');
    const projects = await projectChoices();
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal">← Employee portal</a></div>
      <form class="ot-form" data-api="/api/admin/overtime" data-custom data-today="${today}" data-max="${MAX_DAYS}" data-ahead="${AHEAD_DAYS}" data-holidays="${JSON.stringify(holidays)}" data-done="/admin/overtime/{id}">
        <section class="card">
          <h2>Overtime information</h2>
          <div class="stack-form wide">
            
              <label class="fld span"><span>Project or job</span><span class="combo"><input name="project" required maxlength="200" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="ot-project-menu" placeholder="Type part of the name, TALQ or PRJ number"><div class="combo-menu" id="ot-project-menu" role="listbox" hidden data-projects="${jsonForScript(projects)}"></div></span>
                <small class="muted proj-hint">Pick a project or small job from the list. One that isn't listed can be typed in.</small><input type="hidden" name="job_ref" value=""></label>
            
            <label class="fld"><span>Work to be done</span><textarea name="work_done" rows="4" maxlength="3000" required placeholder="What work is planned, and why it has to be done after hours"></textarea></label>
          </div>
        </section>
        <section class="card">
          <div class="card-h"><h2>Planned hours</h2><span class="right muted ot-sum" aria-live="polite"></span></div>
          <p class="hint">Ask ahead of time, and only work the overtime once a manager accepts it. Overtime can’t be claimed for days already worked. One line per day, from today on (a line for today must start later than now). An end time earlier than the start means the shift runs past midnight. The break is taken off the hours.</p>
          <div class="table-wrap"><table class="grid ot-days">
            <thead><tr><th>Date</th><th>Start</th><th>End</th><th>Break (min)</th><th>Hours</th><th>Rate</th><th></th></tr></thead>
            <tbody>${dayRow(addDays(today, 1), today, addDays(today, AHEAD_DAYS))}</tbody>
          </table></div>
          <button type="button" class="btn btn-ghost ot-add">${icon('plus')}Add another day</button>
          <p class="hint">Rate is for information: 2x on Sundays and public holidays, 1.5x on other days.</p>
        </section>
        <section class="card">
          <h2>Employee signature</h2>
          <div class="lsig" data-name="signature">
            <div class="lsig-tools"><div class="seg"><button type="button" class="on" data-m="draw">Draw</button><button type="button" data-m="type">Type</button></div><button type="button" class="btn btn-ghost btn-sm lsig-clear">Clear</button></div>
            <div class="lsig-pad"><canvas aria-label="Signature drawing area"></canvas><input class="lsig-typed" type="text" maxlength="120" placeholder="Type your full name" aria-label="Typed signature"><span class="lsig-ph">Sign here with your finger, stylus or mouse</span><span class="lsig-line"></span></div>
          </div>
          <p class="muted">Date: <b>${fmtDay(today)}</b>. ${managers.length ? html`<b>${joinNames(managers.map((m) => m.name))}</b> (${managers.length > 1 ? 'managers' : 'manager'})` : 'The manager'} ${managers.length > 1 ? 'are' : 'is'} emailed to accept or deny it. Please wait for their answer before working the overtime.</p>
        </section>
        <p class="form-msg"></p>
        <div class="review-actions"><a class="btn btn-ghost" href="/admin/portal">Cancel</a><button class="btn btn-primary" type="submit">Submit overtime request</button></div>
      </form>`;
    return sendPage(reply, adminPage({ title: 'Request overtime', kicker: 'Employee portal', active: 'portal', user, body, scripts: SCRIPTS }));
  });

  // ------------------------------------------------------------------ Excel report
  app.get('/admin/overtime/excel', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!can(user, 'overtime')) return reply.redirect('/admin/portal');
    const buf = Buffer.from(await (await overtimeWorkbook()).xlsx.writeBuffer());
    await audit(req, { action: 'overtime.excel', summary: `${user.name} downloaded the overtime Excel report` });
    return reply
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="${OVERTIME_EXCEL_NAME}"`)
      .header('cache-control', 'no-store')
      .send(buf);
  });

  // ------------------------------------------------------------------ one request
  app.get<{ Params: { id: string } }>('/admin/overtime/:id', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const o = await getOvertime(req.params.id);
    if (!o || !canSee(user, o)) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/portal">Employee portal</a></p>');
    const [days, events, managers] = await Promise.all([overtimeDays(o.id), overtimeEvents(o.id), listManagers('overtime')]);
    const mgrNames = joinNames(managers.map((m) => m.name));
    const ref = reference(o.number);
    const mine = o.user_id === user.id;
    const split = byRate(days);
    const firstName = o.employee_name.split(' ')[0];

    const decisionCard =
      can(user, 'overtime') && o.status !== 'cancelled'
        ? html`<form data-api="/api/admin/overtime/${o.id}/decision" data-done="/admin/overtime" class="stack-form decision">
            ${o.status !== 'in_review' ? html`<p class="hint">Already ${STATUSES[o.status].toLowerCase()}. You can change the decision; ${firstName} is emailed again.</p>` : ''}
            <label class="fld"><span>Note to ${firstName} (optional)</span><textarea name="note" rows="4" maxlength="3000" placeholder="e.g. Thanks for the extra hours, or why it can't be approved">${o.manager_note}</textarea></label>
            <p class="form-msg"></p>
            <div class="decide-btns">
              <button class="btn btn-ok" type="submit" data-api="/api/admin/overtime/${o.id}/decision?status=accepted" data-confirm="Accept ${ref} (${fmtHours(o.minutes)}) for ${o.employee_name}? They will be emailed." data-done="/admin/overtime" data-ok="Overtime accepted">Accept</button>
              <button class="btn btn-danger" type="submit" data-api="/api/admin/overtime/${o.id}/decision?status=denied" data-confirm="Deny ${ref} for ${o.employee_name}? They will be emailed." data-done="/admin/overtime" data-ok="Overtime denied">Deny</button>
            </div>
          </form>`
        : html`<div class="track-view">
            <div><span>Status</span>${leavePill(o.status)}</div>
            ${o.decided_by_name && o.status !== 'cancelled' ? html`<div><span>Decided by</span><b>${o.decided_by_name}</b><small class="muted">${fmtDateTime(o.decided_at)}</small></div>` : ''}
            ${o.manager_note ? html`<div><span>Manager note</span><p class="pre">${o.manager_note}</p></div>` : ''}
            <p class="hint">${o.status === 'in_review' ? `Only ${managers.length > 1 ? `a manager (${mgrNames})` : `the manager${managers.length ? ` (${mgrNames})` : ''}`} can accept or deny overtime.` : o.status === 'cancelled' ? 'This request was cancelled.' : 'Only the manager can change this.'}</p>
          </div>`;

    const sig = o.signature.type === 'drawn' ? html`<img class="sig-img" src="${o.signature.image}" alt="Signature">` : html`<span class="sig-typed">${o.signature.text}</span>`;

    const body = html`
      <div class="toolbar">
        ${can(user, 'overtime') ? html`<a class="btn btn-ghost" href="/admin/overtime">← Overtime requests</a>` : html`<a class="btn btn-ghost" href="/admin/portal">← Employee portal</a>`}
        <span class="grow"></span>
        <a class="btn btn-ghost" href="/admin/overtime/${o.id}/pdf" target="_blank" rel="noopener">${icon('download')}PDF</a>
        ${mine && o.status === 'in_review' ? html`<button class="btn btn-danger" data-api="/api/admin/overtime/${o.id}/cancel" data-confirm="Cancel your overtime request ${ref}? ${managers.length ? mgrNames : 'The manager'} ${managers.length > 1 ? 'are' : 'is'} told by email." data-done="reload" data-ok="Overtime request cancelled">Cancel request</button>` : ''}
      </div>
      <div class="sugg-cols">
        <div>
          <div class="info">
            <div><span>Employee</span><b>${o.employee_name}</b><small>${o.employee_email}</small></div>
            <div><span>Project / job</span><b>${o.project}</b>${o.job_ref ? html`<small>${o.job_ref}</small>` : ''}</div>
            <div><span>Total</span><b>${fmtHours(o.minutes)}</b><small>${daysCountText(days.length)}${split['2'] ? `: ${fmtHours(split['1.5'])} at 1.5x, ${fmtHours(split['2'])} at 2x` : ''}</small></div>
          </div>
          <section class="card">
            <h2>Work to be done</h2>
            <p class="pre">${o.work_done}</p>
          </section>
          <section class="card">
            <h2>Overtime hours</h2>
            <div class="table-wrap"><table class="grid ot-view">
              <thead><tr><th>Date</th><th>Start</th><th>End</th><th>Break</th><th>Hours</th><th>Rate</th></tr></thead>
              <tbody>${days.map(
                (d) => html`<tr><td class="nowrap">${fmtDay(d.work_date)}</td><td>${d.start_time}</td><td class="nowrap">${d.end_time}${d.end_time < d.start_time ? html` <small class="muted">next day</small>` : ''}</td>
                  <td>${d.break_minutes ? `${d.break_minutes} min` : '—'}</td><td><b>${fmtHours(d.minutes)}</b></td>
                  <td class="nowrap"><span class="pill ${d.rate === '2' ? 'warn' : ''}">${rateText(d.rate)}</span> <small class="muted">${d.day_note}</small></td></tr>`,
              )}</tbody>
              <tfoot><tr><td colspan="4"><b>Total</b></td><td><b>${fmtHours(o.minutes)}</b></td><td></td></tr></tfoot>
            </table></div>
            <p class="muted">Submitted ${fmtDateTime(o.created_at)}. Rate is for information: 2x on Sundays and public holidays.</p>
          </section>
          <section class="card">
            <h2>Employee signature</h2>
            <div class="sig-view">${sig}</div>
            <p class="muted">Signed by ${o.employee_name} on ${fmtDay(o.created_at)}</p>
          </section>
        </div>
        <aside>
          <section class="card tracker">
            <div class="card-h"><h2>${can(user, 'overtime') && o.status !== 'cancelled' ? 'Your decision' : 'Decision'}</h2><span class="right">${leavePill(o.status)}</span></div>
            ${decisionCard}
          </section>
          <section class="card">
            <h2>History</h2>
            <ol class="history">${events.map(
              (e) => html`<li><span class="dot tone-${STATUS_TONE[e.status] || 'grey'}"></span><div><b>${e.status === 'in_review' ? 'Submitted' : STATUSES[e.status]}</b> <small class="muted">${e.user_name} · ${fmtDateTime(e.at)}</small>
                ${e.note && e.note !== 'Submitted' ? html`<small class="h-note pre">${e.note}</small>` : ''}</div></li>`,
            )}</ol>
          </section>
        </aside>
      </div>`;
    return sendPage(reply, adminPage({ title: `${ref} · ${o.employee_name}`, kicker: can(user, 'overtime') ? 'Overtime requests' : 'Employee portal', active: can(user, 'overtime') ? 'manager' : 'portal', user, body }));
  });

  app.get<{ Params: { id: string } }>('/admin/overtime/:id/pdf', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const o = await getOvertime(req.params.id);
    if (!o || !canSee(user, o)) return reply.status(404).send('Not found');
    const pdf = await renderPdf(overtimeDocumentHtml(o, await overtimeDays(o.id)), `${reference(o.number)} · Overtime request`);
    return reply
      .type('application/pdf')
      .header('content-disposition', `inline; filename="${overtimePdfName(o)}"`)
      .header('cache-control', 'no-store')
      .send(pdf);
  });

  // ------------------------------------------------------------------ API
  app.post('/api/admin/overtime', async (req) => {
    const user = requireStaff(req);
    const body = check(newOvertimeSchema, req.body);
    // The TALQ / job number is hidden on the form: take it from the picked project (v0.1.108).
    const talq = talqFor(await projectChoices(), body.project);
    if (talq !== null) body.job_ref = talq;
    const o = await createOvertime(body, user);
    const mail = await notify(o, 'new');
    const managers = await listManagers('overtime');
    await audit(req, { action: 'overtime.create', summary: `${user.name} asked for overtime ${reference(o.number)}: ${fmtHours(o.minutes)} on ${projectText(o)}, ${datesText(o)}. Manager email: ${mail}` });
    return { ok: true, id: o.id, reference: reference(o.number), email: mail, message: emailNote(mail, managersLabel(managers, 'manager')) };
  });

  app.post<{ Params: { id: string }; Querystring: { status?: string } }>('/api/admin/overtime/:id/decision', async (req) => {
    const user = requireCard(req, 'overtime');
    const o = await getOvertime(req.params.id);
    if (!o) throw new HttpError(404, 'Overtime request not found');
    if (o.status === 'cancelled') throw new HttpError(400, 'This request was cancelled by the employee');
    const next = check(decisionSchema, { ...(req.body as object), status: req.query.status ?? (req.body as { status?: string })?.status });
    if (next.status === o.status && next.note === (o.manager_note ?? '')) throw new HttpError(409, `This request is already ${STATUSES[o.status].toLowerCase()}${next.note ? ' with that note' : ''}. Nothing was changed.`);
    const done = await decide(o, next, user.name);
    const mail = await notify(done, 'decided');
    await audit(req, { action: 'overtime.decision', summary: `${STATUSES[done.status]} overtime ${reference(o.number)} for ${o.employee_name} (${fmtHours(o.minutes)}). Employee email: ${mail}` });
    return { ok: true, status: done.status, email: mail, message: emailNote(mail, o.employee_name) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/overtime/:id/cancel', async (req) => {
    const user = requireStaff(req);
    const o = await getOvertime(req.params.id);
    if (!o) throw new HttpError(404, 'Overtime request not found');
    if (o.user_id !== user.id) throw new HttpError(403, 'You can only cancel your own overtime requests');
    if (o.status !== 'in_review') throw new HttpError(400, `This request is already ${STATUSES[o.status].toLowerCase()}, so it can't be cancelled. Ask the manager.`);
    const done = await cancelOvertime(o, user.name);
    const mail = await notify(done, 'cancelled');
    await audit(req, { action: 'overtime.cancel', summary: `${user.name} cancelled overtime request ${reference(o.number)}. Manager email: ${mail}` });
    return { ok: true };
  });
}
