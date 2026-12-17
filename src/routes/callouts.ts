import { z } from 'zod';
import { COMPANIES, companyOf, formPath, getCompany } from '../companies.js';
import type { FastifyInstance } from 'fastify';
import { requireStaff, requireUser, type SessionUser } from '../auth.js';
import { one, query } from '../db.js';
import { callout, URGENCIES } from '../forms/callout.js';
import { displayValue } from '../forms/validate.js';
import { audit } from '../lib/audit.js';
import { HttpError, parse } from '../lib/errors.js';
import { html, raw } from '../lib/html.js';
import { ensurePdf, getSubmission, pdfFileName, refreshExcel, type SubmissionRow } from '../lib/submissions.js';
import { getForm } from '../forms/registry.js';
import { JOBCARD_FORM, isLinked, linkJobCard, linkedJobCards, searchJobCards, unlinkJobCard } from '../callouts/jobcards.js';
import {
  BUTTON_STATUSES, OPEN_STATUSES, STATUSES, STATUS_KEYS, STATUS_TONE, addEntry, addMember, clearReminder, detailsSchema, entries, entrySchema, fmtReminder, fmtSchedule, getCallout,
  reminderMoment, reminderSchema, setReminder, toSaLocal,
  badgeCount, isMember, markRead, memberSchema, members, people, removeMember, saveDetails, setStatus, statusSchema, unreadSql,
  type CalloutRow, type Status,
} from '../callouts/model.js';
import { notifyCallout } from '../callouts/notify.js';
import { adminPage, fmtDateTime, icon, statCard, companyPill } from '../views/layout.js';
import { pageUser, sendPage } from '../lib/pages.js';

// Callouts in the backend: the list of service tickets clients logged, and one ticket with its
// details, photos, Tasks-style status buttons, optional visit details + internal notes, and history.
// No client emails (Jandre, 2026-12-14): a callout is a normal form submission with a status.

const PAGE_SIZE = 50;
const jobcardSchema = z.object({ jobcard_id: z.string().trim().regex(/^[0-9a-f-]{36}$/i, 'Choose a job card') });

export function calloutStatusPill(status: Status) {
  return html`<span class="pill ${STATUS_TONE[status]}">${STATUSES[status]}</span>`;
}

function urgencyPill(u: unknown) {
  const s = String(u ?? '');
  const cls = s === 'Urgent' ? 'high' : s === 'Normal' ? 'medium' : 'low';
  return s ? html`<span class="prio prio-${cls}">${s}</span>` : html`<span class="muted">—</span>`;
}

/** History lines can still name the old Cancelled (before v0.1.77) and Scheduled (before v0.1.115) statuses. */
const HISTORY_LABEL: Record<string, [string, string]> = {
  ...Object.fromEntries(STATUS_KEYS.map((k) => [k, [STATUSES[k], STATUS_TONE[k]]])),
  cancelled: ['Cancelled', 'bad'],
  scheduled: ['Scheduled', 'sched'],
};

// Client emails stopped in v0.1.77; older history lines still show what was sent.
const CLIENT_EMAIL_TEXT: Record<string, [string, string]> = {
  sent: ['ok', 'Client emailed'],
  failed: ['bad', 'Client email failed'],
  not_configured: ['warn', 'Client not emailed: email not set up'],
  no_address: ['warn', 'Client not emailed: no address'],
};

const VIEWS = {
  open: { label: 'Open', statuses: OPEN_STATUSES },
  completed: { label: 'Completed', statuses: ['completed'] as Status[] },
  all: { label: 'All', statuses: STATUS_KEYS },
};
type View = keyof typeof VIEWS;

type ListRow = SubmissionRow & CalloutRow & { photos: number; unread: boolean };

export default async function calloutRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ list
  app.get<{ Querystring: { view?: string; urgency?: string; q?: string; from?: string; to?: string; page?: string; co?: string } }>('/admin/callouts', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const view: View = (req.query.view ?? '') in VIEWS ? (req.query.view as View) : 'open';
    const urgency = URGENCIES.includes(req.query.urgency ?? '') ? req.query.urgency! : '';
    const q = (req.query.q ?? '').trim().slice(0, 100);
    const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);
    const dFrom = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from ?? '') ? req.query.from! : '';
    const dTo = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to ?? '') ? req.query.to! : '';
    const grp = getCompany(req.query.co)?.id ?? ''; // group company (Tally Solutions, Amabutho, TS Networking)
    const filtered = !!(q || urgency || dFrom || dTo || grp);

    const tech = user.isTechnician; // service providers: only the callouts they were added to
    const params: unknown[] = [VIEWS[view].statuses];
    const where = ['c.status = ANY($1::text[])'];
    const mine = (n: number) => `EXISTS (SELECT 1 FROM callout_members m WHERE m.submission_id = s.id AND m.user_id = $${n})`;
    if (tech) {
      params.push(user.id);
      where.push(mine(params.length));
    }
    if (grp) {
      params.push(grp);
      where.push(`s.company = $${params.length}`);
    }
    if (urgency) {
      params.push(urgency);
      where.push(`s.data->>'urgency' = $${params.length}`);
    }
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, (ch) => '\\' + ch)}%`);
    if (words.length) {
      params.push(words);
      where.push(`(s.search_text || ' ' || lower(c.technician)) ILIKE ALL ($${params.length}::text[])`);
    }
    if (dFrom) {
      params.push(dFrom);
      where.push(`s.created_at >= ($${params.length}::date)::timestamp AT TIME ZONE 'Africa/Johannesburg'`);
    }
    if (dTo) {
      params.push(dTo);
      where.push(`s.created_at < ($${params.length}::date + 1)::timestamp AT TIME ZONE 'Africa/Johannesburg'`);
    }
    const w = where.join(' AND ');
    const from = 'FROM submissions s JOIN callouts c ON c.submission_id = s.id';
    const total = (await query<{ n: number }>(`SELECT count(*)::int AS n ${from} WHERE ${w}`, params)).rows[0].n;
    const meParam = `$${params.length + 1}::uuid`;
    const rows = (
      await query<ListRow>(
        `SELECT s.id, s.reference, s.company, s.created_at, s.data, s.email_status, c.status, to_char(c.scheduled_date, 'YYYY-MM-DD') AS scheduled_date, c.scheduled_time, c.technician,
                ${unreadSql(meParam)} AS unread
           ${from} WHERE ${w}
          ORDER BY array_position(ARRAY['new','feedback','acknowledged','in_progress','reminder','completed'], c.status),
                   array_position(ARRAY['Urgent','Normal','Low'], s.data->>'urgency'),
                   c.scheduled_date ASC NULLS LAST, s.created_at DESC
          LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
        [...params, user.id],
      )
    ).rows;
    const c = (
      await query<{ total: number; open: number; fresh: number; urgent: number; feedback: number; completed: number; done30: number }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE c.status = ANY($1::text[]))::int AS open,
                count(*) FILTER (WHERE c.status = 'new')::int AS fresh,
                count(*) FILTER (WHERE c.status = ANY($1::text[]) AND s.data->>'urgency' = 'Urgent')::int AS urgent,
                count(*) FILTER (WHERE c.status = 'feedback')::int AS feedback,
                count(*) FILTER (WHERE c.status = 'completed')::int AS completed,
                count(*) FILTER (WHERE c.status = 'completed' AND c.status_changed_at > now() - interval '30 days')::int AS done30
           ${from}${tech ? ` WHERE ${mine(2)}` : ''}`,
        tech ? [OPEN_STATUSES, user.id] : [OPEN_STATUSES],
      )
    ).rows[0];
    const viewCount: Record<View, number> = { open: c.open, completed: c.completed, all: c.total };
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const qs = (o: Record<string, string>) => `?${new URLSearchParams({ view, urgency, co: grp, q, from: dFrom, to: dTo, ...o })}`;
    const whole = Math.max(c.total, 1);

    const body = html`${tech ? html`<p class="hint">The callouts you were added to. Open one to change its status, add updates and talk to the team.</p>` : html`
      <div class="stats">
        ${statCard({ value: c.fresh, label: 'New', sub: c.fresh ? 'to be acknowledged' : 'all acknowledged', part: c.fresh, whole: Math.max(c.open, 1), tone: c.fresh ? 'red' : 'grey' })}
        ${statCard({ value: c.urgent, label: 'Urgent', sub: c.urgent ? 'open and urgent' : 'nothing urgent open', part: c.urgent, whole: Math.max(c.open, 1), tone: c.urgent ? 'red' : 'grey' })}
        ${statCard({ value: c.feedback, label: 'Feedback required', sub: 'waiting on feedback', part: c.feedback, whole: Math.max(c.open, 1), tone: 'amber' })}
        ${statCard({ value: c.done30, label: 'Completed', sub: 'in the last 30 days', part: c.done30, whole, tone: 'green' })}
      </div>
      <p class="hint">Callouts clients log from the public links, one per group company (${COMPANIES.map((g, i) => html`${i ? ', ' : ''}<a href="${formPath(g.id, callout.slug)}" target="_blank" rel="noopener">${g.name}</a>`)}).
        Callouts are not emailed to anyone. Open a callout to set its status, add updates and talk to the team or a service provider.</p>`}
      <div class="tabs sub" aria-label="Callout status">${(Object.keys(VIEWS) as View[]).map(
        (v) => html`<a href="${qs({ view: v, page: '1' })}" class="${v === view ? 'on' : ''}">${VIEWS[v].label}<i>${viewCount[v]}</i></a>`,
      )}</div>
      <form class="filters" method="get" action="/admin/callouts">
        <input type="hidden" name="view" value="${view}">
        <label class="fld grow"><span>Search</span><input name="q" value="${q}" placeholder="Company, site, contact, technician, CO-…"></label>
        <label class="fld"><span>From</span><input type="date" name="from" value="${dFrom}"></label>
        <label class="fld"><span>To</span><input type="date" name="to" value="${dTo}"></label>
        <label class="fld"><span>Urgency</span><select name="urgency"><option value="">All</option>${URGENCIES.map(
          (u) => html`<option${u === urgency ? raw(' selected') : ''}>${u}</option>`,
        )}</select></label>
        <label class="fld"><span>Group company</span><select name="co"><option value="">All</option>${COMPANIES.map(
          (g) => html`<option value="${g.id}"${g.id === grp ? raw(' selected') : ''}>${g.name}</option>`,
        )}</select></label>
        <button class="btn btn-dark" type="submit">Search</button>
        ${filtered ? html`<a class="btn btn-ghost" href="/admin/callouts?view=${view}">Clear</a>` : ''}
        <span class="right"></span>
        <a class="btn btn-ghost" href="${tech ? '/admin/notifications' : '/admin/settings#notifications'}" title="Notifications on your phone or computer">${icon('bell')}Notifications</a>
        ${tech ? '' : html`<a class="btn btn-ghost" href="/admin/excel" title="One workbook, with a Callout sheet">${icon('download')}Excel workbook</a>`}
      </form>
      <p class="muted">${total} ${total === 1 ? 'callout' : 'callouts'}${filtered ? ' match' : ''}</p>
      <div class="table-wrap"><table class="grid">
        <thead><tr><th>Ref</th><th>Group company</th><th>Logged</th><th>Client &amp; site</th><th>System</th><th>Urgency</th><th>Status</th><th>Visit</th>${tech ? '' : html`<th></th>`}</tr></thead>
        <tbody>${
          rows.length
            ? rows.map(
                (r) => html`<tr data-href="/admin/callouts/${r.id}"${r.unread ? raw(' class="co-unread"') : ''}>
                  <td><a class="ref" href="/admin/callouts/${r.id}">${r.reference}</a>${r.unread ? html` <span class="co-new" title="Something new since you last opened it">New</span>` : ''}</td>
                  <td>${companyPill(r.company)}</td>
                  <td class="nowrap">${fmtDateTime(r.created_at)}</td>
                  <td><b>${displayValue('text', r.data.company)}</b><small class="muted s-what">${displayValue('text', r.data.site_name)} · ${displayValue('text', r.data.contact_name)}</small></td>
                  <td>${displayValue('text', r.data.system_type)}</td>
                  <td>${urgencyPill(r.data.urgency)}</td>
                  <td class="nowrap">${calloutStatusPill(r.status)}</td>
                  <td>${r.scheduled_date && r.status !== 'completed' ? html`${fmtSchedule(r)}${r.technician ? html`<small class="muted s-what">${r.technician}</small>` : ''}` : html`<span class="muted">—</span>`}</td>
                  ${tech ? '' : html`<td class="nowrap"><a href="/admin/submissions/${r.id}/pdf" target="_blank" rel="noopener">PDF</a></td>`}</tr>`,
              )
            : html`<tr><td colspan="${tech ? 8 : 9}" class="empty">No ${view === 'all' ? '' : VIEWS[view].label.toLowerCase() + ' '}callouts${filtered ? ' match your search' : tech ? ' you were added to' : ' yet'}.</td></tr>`
        }</tbody></table></div>
      ${pages > 1 ? html`<div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="${qs({ page: String(page - 1) })}">← Previous</a>` : ''}<span>Page ${page} of ${pages}</span>${page < pages ? html`<a class="btn btn-ghost" href="${qs({ page: String(page + 1) })}">Next →</a>` : ''}</div>` : ''}`;
    return sendPage(reply, adminPage({ title: 'Callouts', active: 'callouts', user, body }));
  });

  // ------------------------------------------------------------------ one callout (a Tasks-style card)
  app.get<{ Params: { id: string } }>('/admin/callouts/:id', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const sub = await getSubmission(req.params.id);
    const co = sub && sub.form_slug === callout.slug ? await getCallout(sub.id) : null;
    if (!sub || !co || (user.isTechnician && !(await isMember(sub.id, user.id)))) {
      return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/callouts">Callouts</a></p>');
    }
    const office = !user.isTechnician;
    if (!user.viewAs) await markRead(sub.id, user.id); // clears it from the count on the Callouts tab
    const d = sub.data;
    const [photos, timeline, onCard, everyone, jobcards] = await Promise.all([
      query<{ id: string; name: string }>(`SELECT id, name FROM submission_files WHERE submission_id = $1 AND kind = 'photo' ORDER BY position`, [sub.id]).then((r) => r.rows),
      entries(sub.id),
      members(sub.id),
      office ? people() : Promise.resolve([]),
      linkedJobCards(sub.id),
    ]);
    const v = (name: string) => displayValue(callout.fields.find((f) => f.name === name)?.type ?? 'text', d[name]);
    const row = (label: string, value: unknown) => html`<div><span>${label}</span>${value || html`<span class="muted">—</span>`}</div>`;
    const email = String(d.contact_email ?? '');
    const phone = String(d.contact_phone ?? '');
    const api = `/api/admin/callouts/${sub.id}`;
    const updates = timeline.filter((e) => e.kind === 'update').reverse();
    const thread = timeline.filter((e) => e.kind === 'message' || e.kind === 'event');
    const history = timeline.filter((e) => e.kind === 'status');
    const lastStatus = [...history].reverse().find((e) => e.status === co.status);
    const msgCount = thread.filter((e) => e.kind === 'message').length;

    const statusRow = html`<div class="co-status" role="group" aria-label="Status">${BUTTON_STATUSES.map(
        (k) => html`<button type="button" class="co-st ${STATUS_TONE[k]} ${co.status === k ? 'on' : ''}" aria-pressed="${co.status === k}" ${co.status === k ? '' : html`data-api="${api}/status" data-body='${JSON.stringify({ status: k })}' data-done="reload"`}>${co.status === k ? '✓ ' : ''}${STATUSES[k]}</button>`,
      )}<button type="button" class="co-st rem ${co.status === 'reminder' ? 'on' : ''}" aria-pressed="${co.status === 'reminder'}" aria-controls="co-remind-box" aria-expanded="false" data-remind-toggle title="${co.remind_at ? 'Change or cancel the reminder' : 'Pick a date and time to be reminded'}">${co.status === 'reminder' ? '✓ ' : ''}Reminder set</button></div>
      <p class="hint">${co.status === 'new'
        ? html`<b>New:</b> nobody has acknowledged it yet. Tap a status to update it.`
        : co.status === 'reminder' && co.remind_at
          ? html`<b>Reminder set</b>${co.remind_by ? ` by ${co.remind_by}` : ''} for ${fmtReminder(co.remind_at)}. When it goes off or is cancelled the status goes back to ${STATUSES[co.status_before_reminder ?? 'acknowledged']}.`
          : lastStatus && lastStatus.user_name !== 'Portal update' ? `Set to ${STATUSES[co.status]} by ${lastStatus.user_name}, ${fmtDateTime(lastStatus.at)}.` : ''}</p>
      <div class="co-remind">
        ${co.remind_at
          ? html`<p class="co-remind-on">⏰ Reminder set for <b>${fmtReminder(co.remind_at)}</b>${co.remind_by ? ` by ${co.remind_by}` : ''}.
              <button type="button" class="link danger" data-api="${api}/reminder" data-method="DELETE" data-done="reload" data-ok="Reminder cancelled">Cancel reminder</button></p>`
          : ''}
        <div class="co-remind-box" id="co-remind-box" hidden>
          <form class="co-inline" data-api="${api}/reminder" data-method="PUT" data-done="reload" data-ok="Reminder set">
            <label class="fld grow"><span>Remind me about this callout again in</span><input type="datetime-local" name="remind_at" required step="60" value="${co.remind_at ? toSaLocal(co.remind_at) : ''}"></label>
            <button class="btn btn-primary" type="submit">Set reminder</button>
            <p class="form-msg"></p>
          </form>
          <div class="co-remind-quick" role="group" aria-label="Quick picks">
            <button type="button" class="chip" data-remind-in="60">1 hour</button>
            <button type="button" class="chip" data-remind-in="180">3 hours</button>
            <button type="button" class="chip" data-remind-at="tomorrow">Tomorrow 08:00</button>
            <button type="button" class="chip" data-remind-at="monday">Monday 08:00</button>
            <button type="button" class="chip" data-remind-in="10080">1 week</button>
          </div>
          <p class="hint">You and everyone on this callout get a notification at that time, and it shows as new again. One reminder per callout: a new one replaces the old one.</p>
        </div>
      </div>`;

    const updatesBlock = html`
      ${updates.length ? html`<ol class="co-updates">${updates.map((u) => html`<li><span class="muted">${fmtDateTime(u.at)} · ${u.user_name}</span><p class="pre">${u.note}</p></li>`)}</ol>` : html`<p class="muted">No updates yet.</p>`}
      <form class="co-inline" data-api="${api}/entries" data-reset data-done="reload"><input type="hidden" name="kind" value="update"><label class="fld grow"><span class="sr">Add an update</span><input name="body" required maxlength="5000" placeholder="Add a progress update…"></label><button class="btn btn-ghost" type="submit">Add</button><p class="form-msg"></p></form>`;

    const visit = office
      ? html`<form data-api="${api}/details" data-ok="Saved" data-done="reload" class="stack-form">
          <div class="co-2">
            <label class="fld"><span>Visit date</span><input type="date" name="scheduled_date" value="${co.scheduled_date ?? ''}"></label>
            <label class="fld"><span>Time</span><input type="time" name="scheduled_time" value="${co.scheduled_time}"></label>
          </div>
          <label class="fld"><span>Technician</span><input name="technician" value="${co.technician}" maxlength="120" placeholder="Who is going"></label>
          <p class="form-msg"></p>
          <div><button class="btn btn-ghost" type="submit">Save visit details</button></div>
        </form>`
      : html`<div class="co-grid">${row('Visit', fmtSchedule(co))}${row('Technician', co.technician)}</div>`;

    const peopleBlock = html`<ul class="co-people">${onCard.length
        ? onCard.map((m) => html`<li><span class="grow">${m.name}${m.user_id === user.id ? ' (you)' : ''}${m.technician ? html` <span class="pill tech">Service Provider</span>` : ''}</span>
            ${office ? html`<button class="link danger" data-api="${api}/members/${m.user_id}" data-method="DELETE" data-confirm="Remove ${m.name} from this callout?" data-done="reload">Remove</button>` : ''}</li>`)
        : html`<li class="muted">Nobody added yet.</li>`}</ul>
      ${office
        ? html`<form class="co-inline" data-api="${api}/members" data-done="reload" data-ok="Added">
            <label class="fld grow"><span>Add to the discussion</span><select name="user_id" required><option value="">Choose a person…</option>${(() => {
              const skip = new Set(onCard.map((m) => m.user_id));
              const opt = (list: typeof everyone) => list.filter((p) => !skip.has(p.id)).map((p) => html`<option value="${p.id}">${p.name}</option>`);
              const staffList = everyone.filter((p) => !p.technician);
              const techs = everyone.filter((p) => p.technician);
              return html`<optgroup label="Office users">${opt(staffList)}</optgroup>${techs.length ? html`<optgroup label="Service Providers">${opt(techs)}</optgroup>` : ''}`;
            })()}</select></label>
            <button class="btn btn-ghost" type="submit">Add</button><p class="form-msg"></p></form>
          <p class="hint">Every office user can open every callout. Service Providers only see the callouts they are added to, under their Callouts tab, and can change the status, add updates and send messages.</p>`
        : ''}`;

    const jobcardBlock = html`${jobcards.length
        ? html`<ul class="co-jobs">${jobcards.map(
            (j) => html`<li><div class="grow"><b>${j.reference}</b><small class="muted s-what">${[j.client, j.site, j.technician].filter(Boolean).join(' · ')}</small>
                <small class="muted">Linked by ${j.linked_by}, ${fmtDateTime(j.linked_at)}</small></div>
              <a class="btn btn-dark sm" href="/admin/callouts/${sub.id}/jobcards/${j.id}/pdf" target="_blank" rel="noopener">PDF</a>
              ${office
                ? html`<a class="btn btn-ghost sm" href="/admin/submissions/${j.id}">Open</a>
                  <button class="link danger" data-api="${api}/jobcards/${j.id}" data-method="DELETE" data-confirm="Unlink ${j.reference} from this callout?" data-done="reload">Unlink</button>`
                : ''}</li>`,
          )}</ul>`
        : html`<p class="muted">No job card linked yet.</p>`}
      ${office
        ? html`<div class="co-jobsearch" data-search="${api}/jobcards" data-link="${api}/jobcards">
            <label class="fld"><span>Find a job card</span><input type="search" placeholder="Reference or TALQ number, e.g. SO-TALQ8250 or 8250" autocomplete="off" maxlength="100"></label>
            <ul class="co-jobs co-results" aria-live="polite"></ul>
          </div>
          <p class="hint">Searches submitted Sign-off &amp; Handover forms (job cards). You can also search by client, site or technician.</p>`
        : ''}`;

    const discussion = html`<ol class="co-msgs">${thread.length
        ? thread.map((e) =>
            e.kind === 'event'
              ? html`<li class="co-ev">${e.note} · ${fmtDateTime(e.at)}</li>`
              : html`<li class="co-m ${e.author_id === user.id ? 'mine' : ''}"><small><b>${e.user_name}</b> · ${fmtDateTime(e.at)}</small><p class="pre">${e.note}</p></li>`,
          )
        : html`<li class="co-ev">No messages yet.</li>`}</ol>
      <form class="co-say" data-api="${api}/entries" data-reset data-done="reload"><input type="hidden" name="kind" value="message">
        <label class="fld"><span class="sr">Write a message</span><textarea name="body" rows="2" required maxlength="5000" placeholder="Write a message to everyone on this callout…"></textarea></label>
        <p class="form-msg"></p><div class="co-say-go"><button class="btn btn-primary" type="submit">Send</button></div></form>`;

    const body = html`
      <div class="toolbar">
        <a class="btn btn-ghost" href="/admin/callouts">← Callouts</a>
        <span class="grow"></span>
        ${office
          ? html`<a class="btn btn-dark" href="/admin/submissions/${sub.id}/pdf" target="_blank" rel="noopener">Open PDF</a>
            <button class="btn btn-danger" data-api="/api/admin/submissions/${sub.id}" data-method="DELETE" data-confirm="Delete ${sub.reference}, its photos, updates and discussion permanently?" data-done="/admin/callouts">Delete</button>`
          : ''}
      </div>
      <div class="info">
        <div><span>Status</span>${calloutStatusPill(co.status)}${co.scheduled_date && co.status !== 'completed' ? html`<small>${fmtSchedule(co)}${co.technician ? ` · ${co.technician}` : ''}</small>` : ''}</div>
        <div><span>Urgency</span>${urgencyPill(d.urgency)}</div>
        <div><span>Logged</span><b>${fmtDateTime(sub.created_at)}</b><small>by ${v('contact_name')}</small></div>
        <div><span>Discussion</span><a href="#discussion"><b>${msgCount} ${msgCount === 1 ? 'message' : 'messages'}</b></a></div>
      </div>
      <div class="sugg-cols">
        <div>
          <section class="card tracker">
            <div class="card-h"><h2>Status</h2><span class="right">${calloutStatusPill(co.status)}</span></div>
            ${statusRow}
            <h3>Updates</h3>
            ${updatesBlock}
          </section>
          <section class="card">
            <h2>The problem</h2>
            <div class="co-grid">
              ${row('System', html`<b>${v('system_type')}</b>`)}
              ${row('Urgency', urgencyPill(d.urgency))}
              ${row('Where on site', v('location'))}
              ${row('Problem started on', v('started_on'))}
            </div>
            <h3>What's wrong</h3>
            <p class="pre">${v('fault_description')}</p>
          </section>
          <section class="card">
            <h2>Client</h2>
            <div class="co-grid">
              ${row('Company', html`<b>${v('company')}</b>`)}
              ${row('Contact person', html`<b>${v('contact_name')}</b>`)}
              ${row('Phone', phone ? html`<a href="tel:${phone.replace(/[^\d+]/g, '')}">${phone}</a>` : '')}
              ${row('Email', email ? html`<a href="mailto:${email}">${email}</a>` : '')}
              ${row('Site name', html`<b>${v('site_name')}</b>`)}
              ${row('Site address', v('site_address'))}
            </div>
          </section>
          <section class="card">
            <h2>Photos</h2>
            ${photos.length
              ? html`<div class="gallery">${photos.map(
                  (f) => html`<a href="/admin/callouts/${sub.id}/photos/${f.id}" target="_blank" rel="noopener" title="${f.name}"><img src="/admin/callouts/${sub.id}/photos/${f.id}" alt="${f.name}" loading="lazy"></a>`,
                )}</div>`
              : html`<p class="muted">No photos were added.</p>`}
          </section>
        </div>
        <aside>
          <section class="card">
            <h2>People on this callout</h2>
            ${peopleBlock}
          </section>
          <section class="card co-thread" id="discussion">
            <h2>Discussion</h2>
            ${discussion}
          </section>
          <section class="card">
            <h2>Visit details</h2>
            ${visit}
          </section>
          <section class="card">
            <h2>Status history</h2>
            <ol class="history">${history.map((e) => {
              const ce = CLIENT_EMAIL_TEXT[e.client_email];
              const [label, tone] = HISTORY_LABEL[e.status] ?? [e.status, 'grey'];
              return html`<li><span class="dot tone-${tone}"></span><div><b>${label}</b> <small class="muted">${e.user_name} · ${fmtDateTime(e.at)}</small>
                ${e.note && e.note !== 'Callout logged' ? html`<small class="h-note pre">${e.note}</small>` : ''}
                ${e.client_message ? html`<small class="h-note pre">To client: ${e.client_message}</small>` : ''}
                ${ce ? html`<small class="h-note"><span class="pill ${ce[0]}">${ce[1]}</span></small>` : ''}</div></li>`;
            })}</ol>
          </section>
        </aside>
      </div>
      <section class="card co-last" id="jobcards">
        <h2>Job card <small class="muted">· last step</small></h2>
        ${jobcardBlock}
      </section>`;
    return sendPage(reply, adminPage({ title: `${sub.reference} · ${v('company')}`, kicker: `Callouts · ${companyOf(sub.company).name}`, active: 'callouts', user, body, scripts: ['/assets/callouts.js?v=2'] }));
  });

  // A linked job card's PDF, opened from the callout (also for service providers on the callout).
  app.get<{ Params: { id: string; jid: string } }>('/admin/callouts/:id/jobcards/:jid/pdf', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const { id, jid } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(jid) || !(await isLinked(id, jid))) return reply.status(404).send('Not found');
    if (user.isTechnician && !(await isMember(id, user.id))) return reply.status(404).send('Not found');
    const job = await getSubmission(jid);
    const def = getForm(JOBCARD_FORM);
    if (!job || !def || job.status !== 'final') return reply.status(404).send('Not found');
    const name = pdfFileName(def, job);
    return reply
      .type('application/pdf')
      .header('content-disposition', `inline; filename="${name.replace(/[^\x20-\x7e]/g, '-').replace(/"/g, '')}"`)
      .send(await ensurePdf(job));
  });

  app.get<{ Params: { id: string; fid: string } }>('/admin/callouts/:id/photos/:fid', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id) || !/^[0-9a-f-]{36}$/i.test(req.params.fid)) return reply.status(404).send('Not found');
    if (user.isTechnician && !(await isMember(req.params.id, user.id))) return reply.status(404).send('Not found');
    const f = await one<{ mime: string; name: string; bytes: Buffer }>(`SELECT mime, name, bytes FROM submission_files WHERE id = $1 AND submission_id = $2 AND kind = 'photo'`, [req.params.fid, req.params.id]);
    if (!f) return reply.status(404).send('Not found');
    return reply
      .type(f.mime)
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'private, max-age=86400')
      .header('content-disposition', `inline; filename="${f.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"`)
      .send(f.bytes);
  });

  // ------------------------------------------------------------------ API
  /** The callout, if this user may work on it: office users on every callout, service providers on the ones they are on. */
  async function load(id: string, user: SessionUser) {
    const sub = await getSubmission(id);
    const before = sub && sub.form_slug === callout.slug ? await getCallout(sub.id) : null;
    if (!sub || !before || (user.isTechnician && !(await isMember(sub.id, user.id)))) throw new HttpError(404, 'Callout not found');
    return { sub, before };
  }
  const me = (u: SessionUser) => ({ id: u.id, name: u.name });

  // The number on the Callouts tab (admin.js asks on every page): callouts with something new for me.
  app.get('/api/admin/callouts/badge', async (req, reply) => {
    const user = requireUser(req);
    reply.header('cache-control', 'no-store');
    return { count: await badgeCount(user) };
  });

  // One tap on a status button (like Tasks).
  app.post<{ Params: { id: string } }>('/api/admin/callouts/:id/status', async (req) => {
    const user = requireUser(req);
    const { sub, before } = await load(req.params.id, user);
    const { status } = parse(statusSchema, req.body);
    const row = await setStatus(sub.id, before, status, me(user));
    if (row) {
      notifyCallout('status', sub.id, me(user), { status: row.status });
      await audit(req, { action: 'callout.status', summary: `Callout ${sub.reference}: status ${STATUSES[before.status]} → ${STATUSES[row.status]}`, detail: { status: row.status } });
      await refreshExcel();
    }
    return { ok: true, status: (row ?? before).status };
  });

  // "Remind me" (like Tasks): anyone who can open the callout. The status shows Reminder set until it goes off.
  app.put<{ Params: { id: string } }>('/api/admin/callouts/:id/reminder', async (req) => {
    const user = requireUser(req);
    const { sub, before } = await load(req.params.id, user);
    const at = reminderMoment(parse(reminderSchema, req.body).remind_at);
    await setReminder(sub.id, before, at, me(user));
    await audit(req, { action: 'callout.reminder', summary: `Reminder on callout ${sub.reference} for ${fmtReminder(at)}` });
    return { ok: true, remind_at: at.toISOString() };
  });
  app.delete<{ Params: { id: string } }>('/api/admin/callouts/:id/reminder', async (req) => {
    const user = requireUser(req);
    const { sub, before } = await load(req.params.id, user);
    await clearReminder(sub.id, before, me(user));
    await audit(req, { action: 'callout.reminder', summary: `Cancelled the reminder on callout ${sub.reference}` });
    return { ok: true };
  });

  // A progress update or a discussion message.
  app.post<{ Params: { id: string } }>('/api/admin/callouts/:id/entries', async (req, reply) => {
    const user = requireUser(req);
    const { sub, before } = await load(req.params.id, user);
    const e = parse(entrySchema, req.body);
    await addEntry(sub.id, before, me(user), e.kind, e.body);
    notifyCallout(e.kind, sub.id, me(user), { text: e.body });
    return reply.status(201).send({ ok: true });
  });

  // Optional visit date/time and technician (office users).
  app.post<{ Params: { id: string } }>('/api/admin/callouts/:id/details', async (req) => {
    const user = requireStaff(req);
    const { sub, before } = await load(req.params.id, user);
    const changes = await saveDetails(sub.id, before, parse(detailsSchema, req.body), me(user));
    if (!changes.length) throw new HttpError(400, 'Nothing changed');
    notifyCallout('details', sub.id, me(user), { text: changes.join(', ') });
    await audit(req, { action: 'callout.update', summary: `Updated callout ${sub.reference}: ${changes.join(', ')}` });
    await refreshExcel();
    return { ok: true };
  });

  // People on the callout (office users add and remove them).
  app.post<{ Params: { id: string } }>('/api/admin/callouts/:id/members', async (req) => {
    const user = requireStaff(req);
    const { sub, before } = await load(req.params.id, user);
    const { user_id } = parse(memberSchema, req.body);
    const name = await addMember(sub.id, before, user_id, me(user));
    notifyCallout('people', sub.id, me(user), { text: name, personId: user_id });
    await audit(req, { action: 'callout.member', summary: `Added ${name} to callout ${sub.reference}` });
    return { ok: true };
  });
  app.delete<{ Params: { id: string; uid: string } }>('/api/admin/callouts/:id/members/:uid', async (req) => {
    const user = requireStaff(req);
    const { sub, before } = await load(req.params.id, user);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.uid)) throw new HttpError(404, 'Not on this callout');
    const name = await removeMember(sub.id, before, req.params.uid, me(user));
    if (name) notifyCallout('people', sub.id, me(user), { text: name, removed: true });
    if (name) await audit(req, { action: 'callout.member', summary: `Removed ${name} from callout ${sub.reference}` });
    return { ok: true };
  });

  // Job cards (Sign-off & Handover) linked to the callout: office users search, link and unlink.
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>('/api/admin/callouts/:id/jobcards', async (req) => {
    const user = requireStaff(req);
    const { sub } = await load(req.params.id, user);
    return { results: await searchJobCards(sub.id, String(req.query.q ?? '')) };
  });
  app.post<{ Params: { id: string } }>('/api/admin/callouts/:id/jobcards', async (req) => {
    const user = requireStaff(req);
    const { sub, before } = await load(req.params.id, user);
    const { jobcard_id } = parse(jobcardSchema, req.body);
    const ref = await linkJobCard(sub.id, before.status, jobcard_id, me(user));
    notifyCallout('jobcard', sub.id, me(user), { text: ref });
    await audit(req, { action: 'callout.jobcard', summary: `Linked job card ${ref} to callout ${sub.reference}` });
    return { ok: true, reference: ref };
  });
  app.delete<{ Params: { id: string; jid: string } }>('/api/admin/callouts/:id/jobcards/:jid', async (req) => {
    const user = requireStaff(req);
    const { sub, before } = await load(req.params.id, user);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.jid)) throw new HttpError(404, 'Not linked');
    const ref = await unlinkJobCard(sub.id, before.status, req.params.jid, me(user));
    if (ref) notifyCallout('jobcard', sub.id, me(user), { text: ref, removed: true });
    if (ref) await audit(req, { action: 'callout.jobcard', summary: `Unlinked job card ${ref} from callout ${sub.reference}` });
    return { ok: true };
  });
}
