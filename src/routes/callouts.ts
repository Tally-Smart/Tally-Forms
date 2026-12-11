import { COMPANIES, companyOf, formPath, getCompany } from '../companies.js';
import type { FastifyInstance } from 'fastify';
import { can, requireUser } from '../auth.js';
import { one, query } from '../db.js';
import { callout, URGENCIES } from '../forms/callout.js';
import { displayValue } from '../forms/validate.js';
import { audit } from '../lib/audit.js';
import { HttpError, parse } from '../lib/errors.js';
import { html, raw } from '../lib/html.js';
import { mailConfigured } from '../lib/mailer.js';
import { getRecipients } from '../lib/settings.js';
import { getSubmission, refreshExcel, type SubmissionRow } from '../lib/submissions.js';
import {
  OPEN_STATUSES, STATUSES, STATUS_KEYS, STATUS_TONE, fmtSchedule, getCallout, trackerSchema, updateTracker,
  type CalloutRow, type Status,
} from '../callouts/model.js';
import { adminPage, badge, fmtDateTime, formTabs, icon, statCard, companyPill } from '../views/layout.js';
import { FORMS } from '../forms/registry.js';
import { pageUser, sendPage } from '../lib/pages.js';

// Callouts tracker in the backend: the list of service tickets clients logged, and one ticket
// with its details, photos, tracker (status, schedule, technician) and history.

const PAGE_SIZE = 50;
const SCRIPTS = ['/assets/callouts.js'];

export function calloutStatusPill(status: Status) {
  return html`<span class="pill ${STATUS_TONE[status]}">${STATUSES[status]}</span>`;
}

function urgencyPill(u: unknown) {
  const s = String(u ?? '');
  const cls = s === 'Urgent' ? 'high' : s === 'Normal' ? 'medium' : 'low';
  return s ? html`<span class="prio prio-${cls}">${s}</span>` : html`<span class="muted">—</span>`;
}

const CLIENT_EMAIL_TEXT: Record<string, [string, string]> = {
  sent: ['ok', 'Client emailed'],
  failed: ['bad', 'Client email failed'],
  not_configured: ['warn', 'Client not emailed: email not set up'],
  no_address: ['warn', 'Client not emailed: no address'],
};

const VIEWS = {
  open: { label: 'Open', statuses: OPEN_STATUSES },
  completed: { label: 'Completed', statuses: ['completed'] as Status[] },
  cancelled: { label: 'Cancelled', statuses: ['cancelled'] as Status[] },
  all: { label: 'All', statuses: STATUS_KEYS },
};
type View = keyof typeof VIEWS;

type ListRow = SubmissionRow & CalloutRow & { photos: number };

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

    const params: unknown[] = [VIEWS[view].statuses];
    const where = ['c.status = ANY($1::text[])'];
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
    const rows = (
      await query<ListRow>(
        `SELECT s.id, s.reference, s.company, s.created_at, s.data, s.email_status, c.status, to_char(c.scheduled_date, 'YYYY-MM-DD') AS scheduled_date, c.scheduled_time, c.technician
           ${from} WHERE ${w}
          ORDER BY array_position(ARRAY['new','in_progress','scheduled','completed','cancelled'], c.status),
                   array_position(ARRAY['Urgent','Normal','Low'], s.data->>'urgency'),
                   CASE WHEN c.status = 'scheduled' THEN c.scheduled_date END, s.created_at DESC
          LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
        params,
      )
    ).rows;
    const c = (
      await query<{ total: number; open: number; fresh: number; urgent: number; scheduled: number; completed: number; cancelled: number; done30: number }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE c.status = ANY($1::text[]))::int AS open,
                count(*) FILTER (WHERE c.status = 'new')::int AS fresh,
                count(*) FILTER (WHERE c.status = ANY($1::text[]) AND s.data->>'urgency' = 'Urgent')::int AS urgent,
                count(*) FILTER (WHERE c.status = 'scheduled')::int AS scheduled,
                count(*) FILTER (WHERE c.status = 'completed')::int AS completed,
                count(*) FILTER (WHERE c.status = 'cancelled')::int AS cancelled,
                count(*) FILTER (WHERE c.status = 'completed' AND c.status_changed_at > now() - interval '30 days')::int AS done30
           ${from}`,
        [OPEN_STATUSES],
      )
    ).rows[0];
    const viewCount: Record<View, number> = { open: c.open, completed: c.completed, cancelled: c.cancelled, all: c.total };
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const qs = (o: Record<string, string>) => `?${new URLSearchParams({ view, urgency, co: grp, q, from: dFrom, to: dTo, ...o })}`;
    const formCounts = new Map((await query<{ form_slug: string; n: number }>('SELECT form_slug, count(*)::int AS n FROM submissions GROUP BY form_slug')).rows.map((x) => [x.form_slug, x.n]));
    const whole = Math.max(c.total, 1);
    const recipients = await getRecipients(callout.slug);

    const body = html`
      <div class="stats">
        ${statCard({ value: c.fresh, label: 'New', sub: c.fresh ? 'to be scheduled' : 'all scheduled', part: c.fresh, whole: Math.max(c.open, 1), tone: c.fresh ? 'red' : 'grey' })}
        ${statCard({ value: c.urgent, label: 'Urgent', sub: c.urgent ? 'open and urgent' : 'nothing urgent open', part: c.urgent, whole: Math.max(c.open, 1), tone: c.urgent ? 'red' : 'grey' })}
        ${statCard({ value: c.scheduled, label: 'Scheduled', sub: 'technician booked', part: c.scheduled, whole: Math.max(c.open, 1), tone: 'amber' })}
        ${statCard({ value: c.done30, label: 'Completed', sub: 'in the last 30 days', part: c.done30, whole, tone: 'green' })}
      </div>
      ${formTabs(FORMS, callout.slug, formCounts)}
      <p class="hint">Callouts clients log from the public links, one per group company (${COMPANIES.map((g, i) => html`${i ? ', ' : ''}<a href="${formPath(g.id, callout.slug)}" target="_blank" rel="noopener">${g.name}</a>`)}).
        ${recipients.length ? html`New callouts are emailed to ${recipients.join(', ')}.` : html`<b>No one is notified of new callouts yet:</b> ${can(user, 'form_settings') ? html`add people under <a href="/admin/form-settings">Manager portal › Form settings</a>.` : 'ask the manager to add people under Manager portal › Form settings.'}`}
        The client is emailed when the callout is received, scheduled and completed.</p>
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
        <a class="btn btn-ghost" href="/admin/excel" title="One workbook, with a Callout sheet">${icon('download')}Excel workbook</a>
      </form>
      <p class="muted">${total} ${total === 1 ? 'callout' : 'callouts'}${filtered ? ' match' : ''}</p>
      <div class="table-wrap"><table class="grid">
        <thead><tr><th>Ref</th><th>Group company</th><th>Logged</th><th>Client &amp; site</th><th>System</th><th>Urgency</th><th>Status</th><th>Scheduled</th><th>Email</th><th></th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map(
                (r) => html`<tr data-href="/admin/callouts/${r.id}">
                  <td><a class="ref" href="/admin/callouts/${r.id}">${r.reference}</a></td>
                  <td>${companyPill(r.company)}</td>
                  <td class="nowrap">${fmtDateTime(r.created_at)}</td>
                  <td><b>${displayValue('text', r.data.company)}</b><small class="muted s-what">${displayValue('text', r.data.site_name)} · ${displayValue('text', r.data.contact_name)}</small></td>
                  <td>${displayValue('text', r.data.system_type)}</td>
                  <td>${urgencyPill(r.data.urgency)}</td>
                  <td class="nowrap">${calloutStatusPill(r.status)}</td>
                  <td>${r.scheduled_date && r.status !== 'new' ? html`${fmtSchedule(r)}${r.technician ? html`<small class="muted s-what">${r.technician}</small>` : ''}` : html`<span class="muted">—</span>`}</td>
                  <td>${badge(r.email_status)}</td>
                  <td class="nowrap"><a href="/admin/submissions/${r.id}/pdf" target="_blank" rel="noopener">PDF</a></td></tr>`,
              )
            : html`<tr><td colspan="10" class="empty">No ${view === 'all' ? '' : VIEWS[view].label.toLowerCase() + ' '}callouts${filtered ? ' match your search' : ' yet'}.</td></tr>`
        }</tbody></table></div>
      ${pages > 1 ? html`<div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="${qs({ page: String(page - 1) })}">← Previous</a>` : ''}<span>Page ${page} of ${pages}</span>${page < pages ? html`<a class="btn btn-ghost" href="${qs({ page: String(page + 1) })}">Next →</a>` : ''}</div>` : ''}`;
    return sendPage(reply, adminPage({ title: 'Submissions', active: 'submissions', user, body, scripts: SCRIPTS }));
  });

  // ------------------------------------------------------------------ one callout
  app.get<{ Params: { id: string } }>('/admin/callouts/:id', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const sub = await getSubmission(req.params.id);
    const co = sub && sub.form_slug === callout.slug ? await getCallout(sub.id) : null;
    if (!sub || !co) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/callouts">Callouts</a></p>');
    const d = sub.data;
    const photos = (await query<{ id: string; name: string }>(`SELECT id, name FROM submission_files WHERE submission_id = $1 AND kind = 'photo' ORDER BY position`, [sub.id])).rows;
    const events = (
      await query<{ at: Date; user_name: string; status: Status; note: string; client_message: string; client_email: string }>(
        'SELECT at, user_name, status, note, client_message, client_email FROM callout_events WHERE submission_id = $1 ORDER BY at, id',
        [sub.id],
      )
    ).rows;
    const v = (name: string) => displayValue(callout.fields.find((f) => f.name === name)?.type ?? 'text', d[name]);
    const row = (label: string, value: unknown) => html`<div><span>${label}</span>${value || html`<span class="muted">—</span>`}</div>`;
    const email = String(d.contact_email ?? '');
    const phone = String(d.contact_phone ?? '');

    const tracker = html`<form data-api="/api/admin/callouts/${sub.id}/tracker" data-ok="Tracker updated" data-done="reload" class="stack-form co-tracker">
        <label class="fld"><span>Status</span><select name="status">${STATUS_KEYS.map(
          (k) => html`<option value="${k}"${k === co.status ? raw(' selected') : ''}>${STATUSES[k]}</option>`,
        )}</select></label>
        <div class="co-sched">
          <div class="co-2">
            <label class="fld"><span>Scheduled date</span><input type="date" name="scheduled_date" value="${co.scheduled_date ?? ''}"></label>
            <label class="fld"><span>Time (optional)</span><input type="time" name="scheduled_time" value="${co.scheduled_time}"></label>
          </div>
          <label class="fld"><span>Technician</span><input name="technician" value="${co.technician}" maxlength="120" placeholder="Who is going"></label>
        </div>
        <label class="fld co-msg"><span>Message to the client (optional)</span><textarea name="client_message" rows="3" maxlength="2000" placeholder="Added to the client's email, e.g. please make sure someone can open the server room."></textarea></label>
        <label class="co-check"><input type="checkbox" name="notify_client" checked> Email the client <small class="muted">(when it is scheduled, rescheduled or completed)</small></label>
        <label class="fld"><span>Internal note (optional)</span><textarea name="note" rows="3" maxlength="5000" placeholder="For the team only. Never sent to the client."></textarea></label>
        ${!mailConfigured() ? html`<p class="warn-text">Outgoing email is not set up, so the client can't be emailed yet.</p>` : ''}
        <p class="form-msg"></p>
        <button class="btn btn-primary" type="submit">Update tracker</button>
      </form>`;

    const body = html`
      <div class="toolbar">
        <a class="btn btn-ghost" href="/admin/callouts">← Callouts</a>
        <span class="grow"></span>
        <a class="btn btn-dark" href="/admin/submissions/${sub.id}/pdf" target="_blank" rel="noopener">Open PDF</a>
        <a class="btn btn-ghost" href="/admin/submissions/${sub.id}">Submission &amp; email</a>
        <button class="btn btn-danger" data-api="/api/admin/submissions/${sub.id}" data-method="DELETE" data-confirm="Delete ${sub.reference}, its photos and its history permanently? The client is not told." data-done="/admin/callouts">Delete</button>
      </div>
      <div class="info">
        <div><span>Status</span>${calloutStatusPill(co.status)}${co.status === 'scheduled' || co.status === 'in_progress' ? html`<small>${fmtSchedule(co)}${co.technician ? ` · ${co.technician}` : ''}</small>` : ''}</div>
        <div><span>Urgency</span>${urgencyPill(d.urgency)}</div>
        <div><span>Logged</span><b>${fmtDateTime(sub.created_at)}</b><small>by ${v('contact_name')}</small></div>
        <div><span>Team email</span>${badge(sub.email_status)}${sub.email_status === 'sent' ? html`<small>to ${(sub.emailed_to ?? []).join(', ')}</small>` : ''}</div>
      </div>
      <div class="sugg-cols">
        <div>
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
            <h2>Photos</h2>
            ${photos.length
              ? html`<div class="gallery">${photos.map(
                  (f) => html`<a href="/admin/callouts/${sub.id}/photos/${f.id}" target="_blank" rel="noopener" title="${f.name}"><img src="/admin/callouts/${sub.id}/photos/${f.id}" alt="${f.name}" loading="lazy"></a>`,
                )}</div>`
              : html`<p class="muted">No photos were added.</p>`}
          </section>
        </div>
        <aside>
          <section class="card tracker">
            <div class="card-h"><h2>Tracker</h2><span class="right">${calloutStatusPill(co.status)}</span></div>
            ${tracker}
          </section>
          <section class="card">
            <h2>History</h2>
            <ol class="history">${events.map((e) => {
              const ce = CLIENT_EMAIL_TEXT[e.client_email];
              return html`<li><span class="dot tone-${STATUS_TONE[e.status]}"></span><div><b>${STATUSES[e.status]}</b> <small class="muted">${e.user_name} · ${fmtDateTime(e.at)}</small>
                ${e.note && e.note !== 'Callout logged' ? html`<small class="h-note pre">${e.note}</small>` : ''}
                ${e.client_message ? html`<small class="h-note pre">To client: ${e.client_message}</small>` : ''}
                ${ce ? html`<small class="h-note"><span class="pill ${ce[0]}">${ce[1]}</span></small>` : ''}</div></li>`;
            })}</ol>
          </section>
        </aside>
      </div>`;
    return sendPage(reply, adminPage({ title: `${sub.reference} · ${v('company')}`, kicker: `Submissions › Callout · ${companyOf(sub.company).name}`, active: 'submissions', user, body, scripts: SCRIPTS }));
  });

  app.get<{ Params: { id: string; fid: string } }>('/admin/callouts/:id/photos/:fid', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id) || !/^[0-9a-f-]{36}$/i.test(req.params.fid)) return reply.status(404).send('Not found');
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
  app.post<{ Params: { id: string } }>('/api/admin/callouts/:id/tracker', async (req) => {
    const user = requireUser(req);
    const sub = await getSubmission(req.params.id);
    const before = sub && sub.form_slug === callout.slug ? await getCallout(sub.id) : null;
    if (!sub || !before) throw new HttpError(404, 'Callout not found');
    const next = parse(trackerSchema, req.body);
    const { row, clientEmail } = await updateTracker(sub, before, next, user.name);
    const changes: string[] = [];
    if (before.status !== row.status) changes.push(`status ${STATUSES[before.status]} → ${STATUSES[row.status]}`);
    if ((before.scheduled_date ?? '') !== (row.scheduled_date ?? '') || before.scheduled_time !== row.scheduled_time) changes.push(`scheduled for ${fmtSchedule(row) || 'nothing'}`);
    if (before.technician !== row.technician) changes.push(`technician ${row.technician || 'none'}`);
    if (clientEmail) changes.push(`client email ${clientEmail.replace('_', ' ')}`);
    await audit(req, {
      action: 'callout.update',
      summary: `Updated callout ${sub.reference}${changes.length ? `: ${changes.join(', ')}` : ''}`,
      detail: { status: row.status, note: next.note || undefined, client_email: clientEmail || undefined },
    });
    await refreshExcel();
    return { ok: true, status: row.status, clientEmail };
  });
}
