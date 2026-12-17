import { COMPANIES, DEFAULT_COMPANY, companyOf, formPath, getCompany } from '../companies.js';
import { notificationsBlock } from './notifications.js';
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { can, canManageUsers, canSetRights, idleMinutesText, type SessionUser } from '../auth.js';
import { config } from '../config.js';
import { MAX_MANAGERS, joinNames, listManagers } from '../leave/model.js';
import { superManager } from '../managers/rights.js';
import { one, query } from '../db.js';
import { FORMS, columnLabel, getForm } from '../forms/registry.js';
import { displayValue } from '../forms/validate.js';
import type { FieldDef, FormData, FormDef, Signature } from '../forms/types.js';
import { audit } from '../lib/audit.js';
import { appCommit, appVersion } from '../lib/app-version.js';
import { changesBetween } from '../lib/changelog.js';
import { EXCEL_NAME, excelPath } from '../lib/excel.js';
import { html, raw } from '../lib/html.js';
import { getRecipients } from '../lib/settings.js';
import { addonSettingsCard } from '../addons/registry.js';
import { JOBCARD_FORM, calloutsFor } from '../callouts/jobcards.js';
import { type SubmissionRow, dataWithoutSignatureImages, ensurePdf, getSubmission, pdfFileName, refreshExcel, renderDocument, submissionTitle, technicianEmail } from '../lib/submissions.js';
import { adminPage, badge, changePasswordPage, fmtDateTime, formTabs, icon, loginPage, statCard, companyPill, companyCard } from '../views/layout.js';
import { ownerName } from './site-reports.js';
import { pageUser, sendPage } from '../lib/pages.js';
import { isMine, mineSql } from '../service-providers/mine.js';
import { CHANGE_PASSWORD_PAGE, longDate, maxAgeText, nextChangeDue } from '../lib/password-age.js';

const PAGE_SIZE = 50;

/**
 * Filter and sort options on the Submissions list, per form tab. Each entry names the form field
 * that holds the client, site and person, so the same dropdowns work on every tab.
 */
type ListPick = { field: string; label: string; all: string };
const LIST_OPTIONS: Record<string, { client?: ListPick; site?: string; person?: ListPick; extra?: ListPick & { options: string[] } }> = {
  'signoff-handover': {
    client: { field: 'client', label: 'Client', all: 'All clients' },
    site: 'site_address_1',
    person: { field: 'technician_name', label: 'Technician', all: 'All technicians' },
  },
  'training-register': {
    client: { field: 'company_name', label: 'Company', all: 'All companies' },
    site: 'site',
    person: { field: 'training_given_by', label: 'Trainer', all: 'All trainers' },
  },
  'site-report': {
    client: { field: 'client', label: 'Client', all: 'All clients' },
    site: 'site_name',
    person: { field: 'technician_name', label: 'Technician', all: 'All technicians' },
  },
  callout: {
    client: { field: 'company', label: 'Company', all: 'All companies' },
    site: 'site_name',
    extra: { field: 'urgency', label: 'Urgency', all: 'Any urgency', options: ['Low', 'Normal', 'Urgent'] },
  },
};

/** Status filter: label and SQL condition. "In progress" only applies to Site Reports. */
const STATUS_FILTERS: Record<string, { label: string; sql: string; siteReportOnly?: boolean }> = {
  review: { label: 'Awaiting review', sql: "status = 'review'" },
  draft: { label: 'In progress (technician)', sql: "status = 'draft'", siteReportOnly: true },
  final: { label: 'Finalised', sql: "status = 'final'" },
  sent: { label: 'Emailed', sql: "status = 'final' AND email_status = 'sent'" },
  unsent: { label: 'Finalised, not emailed', sql: "status = 'final' AND email_status <> 'sent'" },
};

/** Sort choices. Text sorts ignore case and put empty values last; newest breaks ties. */
function sortOptions(slug: string): { key: string; label: string; sql: string }[] {
  const o = LIST_OPTIONS[slug] ?? {};
  const col = (f: string) => `NULLIF(lower(btrim(data->>'${f}')), '') ASC NULLS LAST, created_at DESC`;
  const out = [
    { key: '', label: 'Needs action first', sql: "(status <> 'final') DESC, created_at DESC" },
    { key: 'newest', label: 'Newest first', sql: 'created_at DESC' },
    { key: 'oldest', label: 'Oldest first', sql: 'created_at ASC' },
    { key: 'reference', label: 'Reference A–Z', sql: 'reference ASC' },
  ];
  if (o.client) out.push({ key: 'client', label: `${o.client.label} A–Z`, sql: col(o.client.field) });
  if (o.site) out.push({ key: 'site', label: 'Site A–Z', sql: col(o.site) });
  if (o.person) out.push({ key: 'person', label: `${o.person.label} A–Z`, sql: col(o.person.field) });
  if (o.extra) out.push({ key: 'extra', label: `${o.extra.label}, most urgent first`, sql: `array_position(ARRAY['Urgent','Normal','Low'], data->>'${o.extra.field}') ASC NULLS LAST, created_at DESC` });
  return out;
}

/** Signed-in user, or send them to the sign-in page. */
function safeNext(n: unknown): string {
  return typeof n === 'string' && n.startsWith('/admin') && !n.startsWith('//') ? n : '/admin/portal';
}

/** Inputs for a project manager to edit a submission, grouped by the form's sections. Signatures are shown, not edited. */
function reviewFields(def: FormDef, data: FormData) {
  const input = (f: FieldDef) => {
    const v = data[f.name];
    const val = v === null || v === undefined ? '' : String(v);
    const req = f.required ? raw(' required') : '';
    switch (f.type) {
      case 'signature':
        return html`<div class="fld span"><span>${f.label}</span><div class="sig-view">${
          v ? ((v as Signature).type === 'drawn' ? html`<img src="${(v as Signature & { type: 'drawn' }).image}" alt="Signature">` : html`<i>${(v as Signature & { type: 'typed' }).text}</i> <small class="muted">(typed)</small>`) : html`<span class="muted">Not signed</span>`
        }</div></div>`;
      case 'textarea':
        return html`<label class="fld span"><span>${f.label}</span><textarea name="${f.name}" rows="4"${req}>${val}</textarea></label>`;
      case 'select':
        return html`<label class="fld"><span>${f.label}</span><select name="${f.name}"${req}><option value=""></option>${(f.options ?? []).map(
          (o) => html`<option${o === val ? raw(' selected') : ''}>${o}</option>`,
        )}</select></label>`;
      case 'radio':
        return html`<div class="fld span"><span>${f.label}</span><div class="radios">${(f.options ?? []).map(
          (o) => html`<label><input type="radio" name="${f.name}" value="${o}"${o === val ? raw(' checked') : ''}> ${o}</label>`,
        )}</div></div>`;
      default: {
        const type = f.type === 'number' ? 'number' : f.type === 'tel' ? 'tel' : f.type === 'email' ? 'email' : f.type === 'date' ? 'date' : f.type === 'time' ? 'time' : 'text';
        const extra = f.name === 'talq_number' ? raw(' placeholder="8250, TALQ8250 or TBC" autocapitalize="characters"') : f.type === 'number' ? raw(` min="${f.min ?? ''}" step="any"`) : '';
        return html`<label class="fld${f.span ? ' span' : ''}${f.name === 'talq_number' ? ' talq' : ''}"><span>${f.label}</span><input name="${f.name}" type="${type}" value="${val}"${req}${extra}></label>`;
      }
    }
  };
  const sigView = (v: unknown) =>
    v ? ((v as Signature).type === 'drawn' ? html`<img src="${(v as Signature & { type: 'drawn' }).image}" alt="Signature">` : html`<i>${(v as Signature & { type: 'typed' }).text}</i>`) : html`<span class="muted">Not signed</span>`;
  const repeatRows = (s: { id: string }) => {
    const rep = def.repeat;
    if (!rep || rep.section !== s.id) return '';
    const items = (data[rep.name] as Record<string, unknown>[]) ?? [];
    const inputType = (t: FieldDef['type']) => (t === 'date' || t === 'time' || t === 'number' || t === 'email' ? t : 'text');
    const cellInput = (f: (typeof rep.fields)[number], n: number | string, v: unknown) =>
      html`<input name="${rep.prefix}_${n}_${f.name}" type="${inputType(f.type)}" value="${v == null ? '' : String(v)}"${f.required && rep.editable ? raw(' required') : ''}>`;
    if (!rep.editable) {
      if (!items.length) return html`<p class="muted">No ${rep.label.toLowerCase()} listed.</p>`;
      return html`<div class="table-wrap"><table class="grid review-rows"><thead><tr><th>#</th>${rep.fields.map((f) => html`<th>${f.label}</th>`)}</tr></thead><tbody>${items.map(
        (it, i) => html`<tr><td>${String(i + 1).padStart(2, '0')}</td>${rep.fields.map((f) =>
          f.type === 'signature' ? html`<td><div class="sig-view small">${sigView(it[f.name])}</div></td>` : html`<td>${cellInput(f, i + 1, it[f.name])}</td>`,
        )}</tr>`,
      )}</tbody></table></div>`;
    }
    // Editable rows (work days): the project manager can add and remove days. Rows are sent with a marker
    // so that removing every row also counts.
    const comp = rep.computed ?? [];
    const row = (it: Record<string, unknown>, n: number | string) =>
      html`<tr>${rep.fields.map((f) => html`<td>${cellInput(f, n, it[f.name])}</td>`)}${comp.map(
        (c) => html`<td class="muted">${displayValue('computed', it[c.name]) || '—'}</td>`,
      )}<td><button type="button" class="btn btn-ghost sm" data-repeat-remove aria-label="Remove this row">Remove</button></td></tr>`;
    return html`<div class="repeat-edit" data-repeat="${rep.prefix}" data-max="${rep.max}">
      <h3 class="repeat-h">${rep.label}</h3>
      <input type="hidden" name="${rep.prefix}__rows" value="1">
      <div class="table-wrap"><table class="grid review-rows"><thead><tr>${rep.fields.map((f) => html`<th>${f.label}</th>`)}${comp.map((c) => html`<th>${c.label}</th>`)}<th></th></tr></thead>
      <tbody>${items.map((it, i) => row(it, i + 1))}</tbody></table></div>
      <p class="muted repeat-none"${items.length ? raw(' hidden') : ''}>No ${rep.label.toLowerCase()}.</p>
      <template>${row({}, '__N__')}</template>
      <button type="button" class="btn btn-ghost sm" data-repeat-add>+ ${rep.addLabel ?? 'Add row'}</button>
      ${comp.length ? html`<small class="muted"> ${comp.map((c) => c.label).join(', ')} worked out on save.</small>` : ''}
    </div>`;
  };
  return def.sections.map(
    (s) => html`<section class="card review-sec"><h2>${s.title}</h2>${def.repeat?.editable ? '' : repeatRows(s)}<div class="review-grid">${def.fields.filter((f) => f.section === s.id).map(input)}${(def.computed ?? [])
      .filter((c) => c.section === s.id)
      .map((c) => html`<div class="fld"><span>${c.label}</span><div class="computed">${displayValue('computed', data[c.name]) || '—'} <small class="muted">(worked out on save)</small></div></div>`)}</div>${def.repeat?.editable ? repeatRows(s) : ''}</section>`,
  );
}

/**
 * A service provider's view of one of their own submissions (v0.1.117): look only. The PDF once the
 * final submit is done; a site report not final yet opens in their report editor. No email, delete or review.
 */
function techSubmissionPage(user: SessionUser, def: FormDef, sub: SubmissionRow) {
  const final = sub.status === 'final';
  const editReport = def.kind === 'site-report' && !final && sub.owner_id === user.id; // only the one who started it edits
  const body = html`
    <div class="toolbar">
      <a class="btn btn-ghost" href="/admin/submissions?form=${def.slug}">← ${def.title}</a>
      <span class="grow"></span>
      ${editReport ? html`<a class="btn btn-primary" href="/admin/site-reports/${sub.id}">Continue the report</a>` : ''}
      ${final ? html`<a class="btn btn-dark" href="/admin/submissions/${sub.id}/pdf" target="_blank" rel="noopener">Open PDF</a>
      <a class="btn btn-ghost" href="/admin/submissions/${sub.id}/pdf?download=1">Download</a>` : ''}
    </div>
    ${final ? '' : html`<p class="warn-text">${
      editReport
        ? 'This report is not final yet. You can still make changes until the project manager makes the final submit.'
        : sub.status === 'draft'
          ? 'Still in progress. The PDF is ready after the final submit.'
          : 'Waiting for a project manager to check it and make the final submit. The PDF is ready after that.'
    }</p>`}
    <div class="info">
      <div><span>${final ? 'Reference' : 'Provisional reference'}</span><b>${sub.reference}</b></div>
      <div><span>${def.kind === 'site-report' ? 'Started' : 'Submitted'}</span><b>${fmtDateTime(sub.created_at)}</b></div>
      ${sub.finalised_at ? html`<div><span>Final submit</span><b>${fmtDateTime(sub.finalised_at)}</b></div>` : ''}
    </div>
    <iframe class="docframe" src="/admin/submissions/${sub.id}/document" title="${def.title} ${sub.reference}"></iframe>`;
  return adminPage({ title: `${sub.reference} · ${submissionTitle(def, sub.data)}`, kicker: `${companyOf(sub.company).name} · ${def.title}`, active: 'submissions', user, body });
}

export default async function adminPages(app: FastifyInstance) {
  // Home is the first tab, the Employee portal (service providers are sent on to their site reports from there).
  app.get('/admin', async (req, reply) => reply.redirect('/admin/portal'));

  app.get<{ Querystring: { next?: string; idle?: string } }>('/admin/login', async (req, reply) => {
    if (req.user) return reply.redirect(safeNext(req.query.next));
    const notice = req.query.idle ? `You were signed out after ${idleMinutesText()} without activity. Sign in again to carry on.` : '';
    return sendPage(reply, loginPage(safeNext(req.query.next), notice));
  });

  // ------------------------------------------------------------------ submissions
  app.get<{ Querystring: { form?: string; q?: string; from?: string; to?: string; page?: string; status?: string; client?: string; person?: string; extra?: string; sort?: string; co?: string } }>('/admin/submissions', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const def = getForm(req.query.form ?? '') ?? FORMS[0];
    // Callouts have their own top tab, the callouts tracker (status buttons, visit details, notes).
    if (def.kind === 'callout') return reply.redirect(`/admin/callouts${req.query.q ? `?q=${encodeURIComponent(req.query.q)}` : ''}`);
    const q = (req.query.q ?? '').trim().slice(0, 100);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from ?? '') ? req.query.from! : '';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to ?? '') ? req.query.to! : '';
    const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);
    const opts = LIST_OPTIONS[def.slug] ?? {};
    const statusKey = STATUS_FILTERS[req.query.status ?? ''] && (def.kind === 'site-report' || !STATUS_FILTERS[req.query.status!].siteReportOnly) ? req.query.status! : '';
    const client = opts.client ? (req.query.client ?? '').trim().slice(0, 200) : '';
    const person = opts.person ? (req.query.person ?? '').trim().slice(0, 200) : '';
    const extra = opts.extra?.options.includes(req.query.extra ?? '') ? req.query.extra! : '';
    const sorts = sortOptions(def.slug);
    const sort = sorts.find((x) => x.key === (req.query.sort ?? '')) ?? sorts[0];
    // Which company in the Tally Solutions group (Tally Solutions, Amabutho, TS Networking).
    const co = getCompany(req.query.co)?.id ?? '';
    const filtered = !!(q || from || to || statusKey || client || person || extra || co);

    const where = ['form_slug = $1'];
    const params: unknown[] = [def.slug];
    // Service providers: only their own submissions (v0.1.117), in every count and dropdown on this page too.
    const tech = user.isTechnician;
    if (tech) where.push(mineSql(user, params));
    if (co) {
      params.push(co);
      where.push(`company = $${params.length}`);
    }
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
    if (words.length) {
      params.push(words);
      where.push(`search_text ILIKE ALL ($${params.length}::text[])`);
    }
    if (from) {
      params.push(from);
      where.push(`created_at >= ($${params.length}::date)::timestamp AT TIME ZONE 'Africa/Johannesburg'`);
    }
    if (to) {
      params.push(to);
      where.push(`created_at < ($${params.length}::date + 1)::timestamp AT TIME ZONE 'Africa/Johannesburg'`);
    }
    if (statusKey) where.push(`(${STATUS_FILTERS[statusKey].sql})`);
    // Field names below come from LIST_OPTIONS (fixed in code), values are always parameters.
    for (const [pick, value] of [[opts.client, client], [opts.person, person], [opts.extra, extra]] as const) {
      if (!pick || !value) continue;
      params.push(value.toLowerCase());
      where.push(`lower(btrim(data->>'${pick.field}')) = $${params.length}`);
    }
    const w = where.join(' AND ');
    const total = (await query<{ n: number }>(`SELECT count(*)::int AS n FROM submissions WHERE ${w}`, params)).rows[0].n;
    const rows = (
      await query(`SELECT id, reference, company, created_at, ${dataWithoutSignatureImages()} AS data, email_status, status, owner_id FROM submissions WHERE ${w} ORDER BY ${sort.sql} LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`, params)
    ).rows;
    const countParams: unknown[] = [];
    const countWhere = tech ? `WHERE ${mineSql(user, countParams)}` : '';
    const counts = new Map((await query<{ form_slug: string; n: number }>(`SELECT form_slug, count(*)::int AS n FROM submissions ${countWhere} GROUP BY form_slug`, countParams)).rows.map((r) => [r.form_slug, r.n]));
    const s = (
      await query<{ total: number; week: number; sent: number; review: number; draft: number }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS week,
                count(*) FILTER (WHERE email_status = 'sent')::int AS sent,
                count(*) FILTER (WHERE status = 'review')::int AS review,
                count(*) FILTER (WHERE status = 'draft')::int AS draft
           FROM submissions WHERE form_slug = $1`,
        [def.slug],
      )
    ).rows[0];
    const unsent = s.total - s.sent - s.review - s.draft;
    const pages =Math.max(1, Math.ceil(total / PAGE_SIZE));
    const qs = (p: number) => `?${new URLSearchParams({ form: def.slug, q, from, to, status: statusKey, co, client, person, extra, sort: sort.key, page: String(p) })}`;
    // Choices for the Client and Technician dropdowns: the names already used on this form.
    const distinct = async (field: string) => {
      const dp: unknown[] = [def.slug];
      const mine = tech ? `AND ${mineSql(user, dp)}` : '';
      return (
        await query<{ v: string }>(
          `SELECT min(btrim(data->>'${field}')) AS v FROM submissions
            WHERE form_slug = $1 AND btrim(coalesce(data->>'${field}', '')) <> '' ${mine}
            GROUP BY lower(btrim(data->>'${field}')) ORDER BY 1 LIMIT 300`,
          dp,
        )
      ).rows.map((r) => r.v);
    };
    const clientChoices = opts.client ? await distinct(opts.client.field) : [];
    const personChoices = opts.person ? await distinct(opts.person.field) : [];
    const pickSelect = (name: string, pick: ListPick | undefined, choices: string[], current: string) => {
      if (!pick) return '';
      if (current && !choices.some((c) => c.toLowerCase() === current.toLowerCase())) choices = [current, ...choices];
      return html`<label class="fld"><span>${pick.label}</span><select name="${name}" data-autosubmit>
        <option value="">${pick.all}</option>
        ${choices.map((c) => html`<option value="${c}" ${c.toLowerCase() === current.toLowerCase() ? raw('selected') : ''}>${c}</option>`)}
      </select></label>`;
    };

    const cell = (r: any, c: string) => {
      if (def.repeat?.name === c) return String(((r.data[c] as unknown[]) ?? []).length);
      const f = def.fields.find((x) => x.name === c);
      return displayValue(f?.type ?? 'text', r.data[c]) || '—';
    };

    // Where a row opens: a site report the service provider started, not final yet, opens in their report editor.
    const ownReport = (r: any) => tech && def.kind === 'site-report' && r.status !== 'final' && r.owner_id === user.id;
    const rowHref = (r: any) => (ownReport(r) ? `/admin/site-reports/${r.id}` : `/admin/submissions/${r.id}`);
    const rowAction = (r: any) =>
      tech
        ? r.status === 'final'
          ? html`<a href="/admin/submissions/${r.id}/pdf" target="_blank" rel="noopener">PDF</a>`
          : ownReport(r)
            ? html`<a href="/admin/site-reports/${r.id}">Continue</a>`
            : html`<a href="/admin/submissions/${r.id}">${r.status === 'draft' ? 'In progress' : 'Waiting for review'}</a>`
        : r.status === 'review'
          ? html`<a href="/admin/submissions/${r.id}/edit">Review</a>`
          : r.status === 'draft'
            ? html`<a href="/admin/submissions/${r.id}">In progress</a>`
            : html`<a href="/admin/submissions/${r.id}/pdf" target="_blank" rel="noopener">PDF</a>`;
    const body = html`
      ${tech ? html`<p class="hint">Your own submissions: the ones you sent while signed in, and the ones that name you as the technician or trainer. Open one to see it, or its PDF once the final submit is done.</p>` : html`<div class="stats">
        ${statCard({ value: s.week, label: 'This week', sub: `${s.total} ${def.title} kept in total`, part: s.week, whole: Math.max(s.total, 1) })}
        ${statCard({ value: s.sent, label: 'Emailed', sub: s.total ? `${Math.round((s.sent / s.total) * 100)}% of submissions` : 'nothing yet', part: s.sent, whole: Math.max(s.total, 1), tone: 'green' })}
        ${statCard({ value: unsent, label: 'Not emailed', sub: unsent ? 'finalised, not sent yet' : 'all clear', part: unsent, whole: Math.max(s.total, 1), tone: unsent ? 'amber' : 'grey' })}
        ${def.kind === 'site-report'
          ? statCard({ value: s.draft + s.review, label: 'Not final yet', sub: s.draft + s.review ? `${s.draft} in progress · ${s.review} submitted, waiting for final submit` : 'nothing open', part: s.draft + s.review, whole: Math.max(s.total, 1), tone: s.draft + s.review ? 'amber' : 'grey' })
          : statCard({ value: s.review, label: 'Awaiting review', sub: s.review ? 'project manager to check and send' : 'nothing waiting', part: s.review, whole: Math.max(s.total, 1), tone: s.review ? 'amber' : 'grey' })}
      </div>`}
      ${formTabs(FORMS, def.slug, counts)}
      <form class="filters" method="get" action="/admin/submissions">
        <input type="hidden" name="form" value="${def.slug}">
        <label class="fld grow"><span>Search</span><input name="q" value="${q}" placeholder="${def.fields.filter((f) => f.searchable).slice(0, 4).map((f) => f.label).join(', ')}, reference…" autofocus></label>
        <label class="fld"><span>From</span><input type="date" name="from" value="${from}"></label>
        <label class="fld"><span>To</span><input type="date" name="to" value="${to}"></label>
        <button class="btn btn-dark" type="submit">Search</button>
        ${filtered || sort.key ? html`<a class="btn btn-ghost" href="/admin/submissions?form=${def.slug}">Clear</a>` : ''}
        ${tech ? '' : html`<a class="btn btn-ghost right" href="/admin/excel" title="One workbook, a sheet per form">${icon('download')}Excel workbook</a>`}
        ${def.kind === 'site-report' ? html`<a class="btn btn-primary${tech ? ' right' : ''}" href="/admin/site-reports/new">${icon('plus')}New site report</a>` : ''}
        <div class="filters-row">
          <span class="filters-tag">${icon('filter')}Filter</span>
          <label class="fld"><span>Status</span><select name="status" data-autosubmit>
            <option value="">All statuses</option>
            ${Object.entries(STATUS_FILTERS)
              .filter(([, f]) => def.kind === 'site-report' || !f.siteReportOnly)
              .map(([k, f]) => html`<option value="${k}" ${k === statusKey ? raw('selected') : ''}>${f.label}</option>`)}
          </select></label>
          <label class="fld"><span>Group company</span><select name="co" data-autosubmit>
            <option value="">All group companies</option>
            ${COMPANIES.map((c) => html`<option value="${c.id}" ${c.id === co ? raw('selected') : ''}>${c.name}</option>`)}
          </select></label>
          ${pickSelect('client', opts.client, clientChoices, client)}
          ${pickSelect('person', opts.person, personChoices, person)}
          ${opts.extra ? pickSelect('extra', opts.extra, opts.extra.options, extra) : ''}
          <span class="filters-tag sort">${icon('sort')}Sort</span>
          <label class="fld"><span>Sort by</span><select name="sort" data-autosubmit>
            ${sorts.map((o) => html`<option value="${o.key}" ${o.key === sort.key ? raw('selected') : ''}>${o.label}</option>`)}
          </select></label>
        </div>
      </form>
      <p class="muted">${total} ${total === 1 ? 'submission' : 'submissions'}${filtered ? ' match' : ''}${sort.key ? ` · sorted ${sort.label.charAt(0).toLowerCase() + sort.label.slice(1)}` : ''}</p>
      <div class="table-wrap"><table class="grid">
        <thead><tr><th>Reference</th><th>Group company</th><th>Submitted</th>${def.listColumns.map((c) => html`<th>${columnLabel(def, c)}</th>`)}<th>Email</th><th></th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map(
                (r) => html`<tr data-href="${rowHref(r)}">
                  <td><a href="${rowHref(r)}" class="ref">${r.reference}</a></td>
                  <td>${companyPill(r.company)}</td>
                  <td class="nowrap">${fmtDateTime(r.created_at)}</td>
                  ${def.listColumns.map((c) => html`<td>${cell(r, c)}</td>`)}
                  <td>${badge(r.email_status)}</td>
                  <td class="nowrap">${rowAction(r)}</td></tr>`,
              )
            : html`<tr><td colspan="${def.listColumns.length + 5}" class="empty">No submissions${filtered ? ' match your search and filters' : ' yet'}.</td></tr>`
        }</tbody></table></div>
      ${pages > 1 ? html`<div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="${qs(page - 1)}">← Newer</a>` : ''}<span>Page ${page} of ${pages}</span>${page < pages ? html`<a class="btn btn-ghost" href="${qs(page + 1)}">Older →</a>` : ''}</div>` : ''}`;
    return sendPage(reply, adminPage({ title: 'Submissions', active: 'submissions', user, body }));
  });

  app.get<{ Params: { id: string } }>('/admin/submissions/:id', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const sub = await getSubmission(req.params.id);
    const def = sub && getForm(sub.form_slug);
    if (!sub || !def || (user.isTechnician && !isMine(user, sub))) return reply.status(404).send('Not found');
    if (user.isTechnician) return sendPage(reply, techSubmissionPage(user, def, sub));
    const draft = sub.status === 'review';
    // A site report the technician is still working on (only they make the final submit).
    const inProgress = sub.status === 'draft';
    const deleteBtn = html`<button class="btn btn-danger" data-api="/api/admin/submissions/${sub.id}" data-method="DELETE" data-confirm="Delete ${sub.reference} permanently?${draft ? '' : ' Its PDF and Excel row are removed too.'}" data-done="/admin/submissions?form=${def.slug}">Delete</button>`;
    const techTo = technicianEmail(sub);
    const owner = await ownerName(sub); // site reports, and other forms sent while signed in (v0.1.117)
    // A job card linked to callouts (v0.1.78): link back to each callout.
    const linkedCallouts = def.slug === JOBCARD_FORM ? await calloutsFor(sub.id) : [];
    const emailBtn =
      sub.email_status === 'not_sent'
        ? html`<button class="btn btn-primary" data-api="/api/admin/submissions/${sub.id}/email" data-confirm="Email ${sub.reference} to the ${def.title} recipients${techTo ? ` and the technician (${techTo})` : ''} now?" data-done="reload" data-ok="Email step finished">${icon('mail')}Email now</button>`
        : html`<button class="btn btn-ghost" data-api="/api/admin/submissions/${sub.id}/email" data-done="reload" data-ok="Email step finished">Send email again</button>`;
    // Copies emailed to the technician (draft on their submit, final on the PM's final submit).
    const techLog = sub.tech_emails ?? [];
    const techBox =
      techTo || techLog.length
        ? html`<div><span>Technician copy</span>${
            techLog.length
              ? techLog.map(
                  (t) => html`<small>${t.kind === 'final' ? 'Final' : 'Draft'} to ${t.to} · ${t.status === 'sent' ? 'emailed' : t.status === 'failed' ? 'failed' : 'email not set up'} · ${fmtDateTime(new Date(t.at))}</small>${t.error ? html`<small class="err-text">${t.error}</small>` : ''}`,
                )
              : html`<small>${techTo} · not emailed yet</small>`
          }${
            techTo && (sub.status === 'review' || sub.status === 'final')
              ? html`<button class="btn btn-ghost btn-sm" data-api="/api/admin/submissions/${sub.id}/email-technician" data-confirm="Email the ${sub.status === 'final' ? 'final' : 'draft'} copy of ${sub.reference} to ${techTo}?" data-done="reload" data-ok="Sent to the technician">Email technician again</button>`
              : ''
          }</div>`
        : '';
    const body = html`
      <div class="toolbar">
        <a class="btn btn-ghost" href="/admin/submissions?form=${def.slug}">← ${def.title}</a>
        <span class="grow"></span>
        ${
          inProgress
            ? html`<a class="btn btn-primary" href="/admin/site-reports/${sub.id}">Review, edit &amp; submit</a>`
            : draft
            ? html`<a class="btn btn-primary" href="${def.kind === 'site-report' ? `/admin/site-reports/${sub.id}` : `/admin/submissions/${sub.id}/edit`}">Review, edit &amp; submit</a>`
            : html`${linkedCallouts.map((c) => html`<a class="btn btn-ghost" href="/admin/callouts/${c.id}" title="This job card is linked to callout ${c.reference}">Callout ${c.reference}</a>`)}${def.kind === 'callout' ? html`<a class="btn btn-primary" href="/admin/callouts/${sub.id}">Open callout</a>` : emailBtn}
        <a class="btn btn-dark" href="/admin/submissions/${sub.id}/pdf" target="_blank" rel="noopener">Open PDF</a>
        <a class="btn btn-ghost" href="/admin/submissions/${sub.id}/pdf?download=1">Download</a>`
        }
        ${deleteBtn}
      </div>
      ${
        inProgress
          ? html`<p class="warn-text">${owner?.technician ? `${owner.name} is still working on this report` : 'This report is still in progress'} and has not pressed Submit yet. You can already review and edit it, and make the final submit if needed.</p>`
          : draft && def.kind === 'site-report'
          ? html`<p class="warn-text">Submitted by ${owner?.technician ? owner.name : 'the technician'} as a first draft. Check the drawings, photos, marks and descriptions and correct anything that is wrong, then make the <b>Final submit</b>. Only then is the PDF made, and you send it with <b>Email now</b>.${owner?.technician ? ' The technician can still make changes until then.' : ''}</p>`
          : draft
          ? html`<p class="warn-text">Waiting for review. A project manager checks this, fills in the TALQ number and makes the final submit. Only then is the PDF made and the email sent${techTo ? ` (to the ${def.title} recipients and the technician, ${techTo})` : ''}.</p>`
          : sub.email_status === 'not_sent'
            ? html`<p class="warn-text">Finalised but not emailed yet. Check the PDF, then press <b>Email now</b>.</p>`
            : ''
      }
      <div class="info">
        <div><span>${draft || inProgress ? 'Provisional reference' : 'Reference'}</span><b>${sub.reference}</b></div>
        <div><span>${def.kind === 'site-report' ? 'Started' : 'Submitted'}</span><b>${fmtDateTime(sub.created_at)}</b>${owner ? html`<small>by ${owner.name}${owner.technician ? ' (service provider)' : ''}</small>` : ''}</div>
        ${sub.finalised_at ? html`<div><span>Final submit</span><b>${fmtDateTime(sub.finalised_at)}</b><small>by ${sub.finalised_by ?? ''}</small></div>` : ''}
        <div><span>Email</span>${badge(sub.email_status)}${sub.email_status === 'sent' ? html`<small>to ${(sub.emailed_to ?? []).join(', ')} · ${fmtDateTime(sub.emailed_at)}</small>` : ''}${sub.email_error ? html`<small class="err-text">${sub.email_error}</small>` : ''}</div>
        ${techBox}
      </div>
      <iframe class="docframe" src="/admin/submissions/${sub.id}/document" title="${def.title} ${sub.reference}"></iframe>`;
    return sendPage(reply, adminPage({ title: `${sub.reference} · ${submissionTitle(def, sub.data)}`, kicker: `${companyOf(sub.company).name} · ${def.title}`, active: def.kind === 'callout' ? 'callouts' : 'submissions', user, body }));
  });

  app.get<{ Params: { id: string } }>('/admin/submissions/:id/edit', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const sub = await getSubmission(req.params.id);
    const def = sub && getForm(sub.form_slug);
    if (!sub || !def) return reply.status(404).send('Not found');
    if (sub.status !== 'review' || user.isTechnician) return reply.redirect(`/admin/submissions/${sub.id}`);
    if (def.kind === 'site-report') return reply.redirect(`/admin/site-reports/${sub.id}`);
    const body = html`
      <div class="toolbar">
        <a class="btn btn-ghost" href="/admin/submissions/${sub.id}">← Back</a>
        <span class="grow"></span>
      </div>
      <p class="hint">Check what the technician submitted and correct anything that is wrong. Fill in the TALQ number (8250 or TALQ8250).
        <b>Save changes</b> keeps it waiting for review. <b>Final submit</b> gives it its reference (${def.prefix}-TALQ####-01), makes the PDF and adds it to Excel.
        You then check the PDF and press <b>Email now</b>.</p>
      <form class="review-form" data-api="/api/admin/submissions/${sub.id}/review" data-ok="Changes saved" data-done="reload">
        ${reviewFields(def, sub.data)}
        <p class="form-msg"></p>
        <div class="review-actions">
          <button class="btn btn-ghost" type="submit">Save changes</button>
          <button class="btn btn-primary" type="submit" data-api="/api/admin/submissions/${sub.id}/finalise" data-ok="Final submit done" data-done="/admin/submissions/{id}"
            data-confirm="Make the final submit? The reference is fixed, the PDF is made and the form can no longer be edited.">Final submit</button>
        </div>
      </form>`;
    return sendPage(reply, adminPage({ title: `Review ${sub.reference} · ${submissionTitle(def, sub.data)}`, kicker: `${companyOf(sub.company).name} · ${def.title}`, active: 'submissions', user, body }));
  });

  app.get<{ Params: { id: string } }>('/admin/submissions/:id/document', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const sub = await getSubmission(req.params.id);
    const def = sub && getForm(sub.form_slug);
    if (!sub || !def || (user.isTechnician && !isMine(user, sub))) return reply.status(404).send('Not found');
    return reply
      .type('text/html; charset=utf-8')
      .header('content-security-policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'self'")
      .send(await renderDocument(def, sub));
  });

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>('/admin/submissions/:id/pdf', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const sub = await getSubmission(req.params.id);
    const def = sub && getForm(sub.form_slug);
    if (!sub || !def || (user.isTechnician && !isMine(user, sub))) return reply.status(404).send('Not found');
    if (sub.status !== 'final') return reply.redirect(`/admin/submissions/${sub.id}`);
    const pdf = await ensurePdf(sub);
    const name = pdfFileName(def, sub);
    return reply
      .type('application/pdf')
      .header('content-disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name.replace(/[^\x20-\x7e]/g, '-').replace(/"/g, '')}"`)
      .send(pdf);
  });

  app.get('/admin/excel', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    if (!fs.existsSync(excelPath())) await refreshExcel();
    await audit(req, { action: 'excel.download', summary: `${user.name} downloaded the Excel workbook` });
    return reply
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="${EXCEL_NAME}"`)
      .header('cache-control', 'no-store')
      .send(fs.createReadStream(excelPath()));
  });

  // ------------------------------------------------------------------ forms & links
  // Everyone sees the same form cards as the public landing page. The settings (recipients,
  // pre-filled links, submission counts) are on Form settings, a Manager portal card.
  // Step 1: one card per company in the Tally Solutions group, with its logo (v0.1.60).
  // Step 2 (/admin/forms/<company>): that company's 4 form cards.
  app.get('/admin/forms', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const body = html`<p class="hint">Pick the company in the Group of Companies, then the form. The same forms are on the public page (${config.publicUrl}).${
      can(user, 'form_settings') ? html` Who gets emailed and pre-filled links are under <a href="/admin/form-settings">Manager portal › Form settings</a>.` : ''
    }</p><div class="co-cards">${COMPANIES.map((co) => companyCard(co, `/admin/forms/${co.id}`))}</div>`;
    return sendPage(reply, adminPage({ title: 'Forms & Links', active: 'forms', user, body }));
  });

  app.get<{ Params: { company: string } }>('/admin/forms/:company', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const co = getCompany(req.params.company);
    if (!co) return reply.redirect('/admin/forms');
    const cards = FORMS.map((def) => {
      const signIn = def.kind === 'site-report';
      const startUrl = `/admin/site-reports/new${co.id === DEFAULT_COMPANY ? '' : `?company=${co.id}`}`;
      const href = signIn ? startUrl : formPath(co.id, def.slug);
      const link = signIn ? `${config.publicUrl}${startUrl}` : `${config.publicUrl}${formPath(co.id, def.slug)}`;
      return html`<div class="choice">
        <span class="kick">${def.prefix}${signIn ? ' · Sign-in needed' : ''}</span><h2>${def.title}</h2><p>${def.description}</p>
        <ul>${def.sections.map((sec) => html`<li>${sec.title}</li>`)}</ul>
        <div class="choice-acts">
          <a class="btn btn-primary" href="${href}" ${signIn ? '' : raw('target="_blank" rel="noopener"')}>${signIn ? 'New site report →' : 'Open form →'}</a>
          <button type="button" class="btn btn-ghost" data-copy="${link}">Copy link</button>
        </div></div>`;
    });
    const body = html`<div class="co-head"><a class="btn btn-ghost" href="/admin/forms">← All companies</a>
        <img src="/${co.badge}" alt=""><h2>${co.name}</h2></div>
      <p class="hint">Open a form or copy its link to send to a client.</p>
      <div class="choose">${cards}</div>`;
    return sendPage(reply, adminPage({ title: 'Forms & Links', kicker: `Tally Smart Portal · ${co.name}`, active: 'forms', user, body }));
  });

  // ------------------------------------------------------------------ form settings (manager only, a Manager portal card)
  app.get('/admin/form-settings', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    if (!can(user, 'form_settings')) return reply.redirect('/admin/forms');
    const counts = new Map((await query<{ form_slug: string; n: number }>('SELECT form_slug, count(*)::int AS n FROM submissions GROUP BY form_slug')).rows.map((r) => [r.form_slug, r.n]));
    const cards = await Promise.all(
      FORMS.map(async (def) => {
        const link = `${config.publicUrl}/f/${def.slug}`;
        const recipients = await getRecipients(def.slug);
        return html`<section class="card">
          <div class="card-h"><span class="badge">${def.prefix}</span><h2>${def.title}</h2><span class="muted">${counts.get(def.slug) ?? 0} submissions</span>
            <a class="btn btn-ghost sm right" href="/admin/submissions?form=${def.slug}">View submissions</a></div>
          <p class="muted">${def.description}</p>
          <div class="cols">
            ${def.kind === 'site-report' ? html`<div>
              <h3>Sign-in needed</h3>
              <p class="hint">Site reports have no public link. Service Providers sign in to the backend with their own account (add them under <a href="/admin/users">Users</a>) and only see the reports they started. Project managers start one with <b>New site report</b> under Submissions.</p>
              <div class="copyrow"><input readonly value="${config.publicUrl}/admin/site-reports"><button class="btn btn-dark sm" data-copy="${config.publicUrl}/admin/site-reports">Copy</button><a class="btn btn-ghost sm" href="/admin/site-reports/new">New site report</a></div>
            </div>` : html`<div>
              <h3>Public link</h3>
              <p class="hint">Anyone with this link can fill in and submit the form. No sign-in needed.</p>
              <div class="copyrow"><input readonly value="${link}"><button class="btn btn-dark sm" data-copy="${link}">Copy</button><a class="btn btn-ghost sm" href="${link}" target="_blank" rel="noopener">Open</a></div>
              <div class="prefill" data-base="${link}" data-title="${def.title}">
                <h3>Pre-filled link</h3>
                <p class="hint">Fill in the job details. The client gets a link with these already filled in. Technicians can also do this from the form itself with <b>Share link</b>.</p>
                <div class="pf-grid"><label class="fld"><span>Group company</span><select data-co>${COMPANIES.map(
                  (co) => html`<option value="${config.publicUrl}${formPath(co.id, def.slug)}">${co.name}</option>`,
                )}</select></label>${def.fields
                  .filter((f) => f.prefill)
                  .map((f) =>
                    f.type === 'select'
                      ? html`<label class="fld"><span>${f.label}</span><select name="${f.name}"><option value=""></option>${(f.options ?? []).map((o) => html`<option>${o}</option>`)}</select></label>`
                      : html`<label class="fld"><span>${f.label}</span><input name="${f.name}" type="${f.type === 'date' ? 'date' : 'text'}"></label>`,
                  )}</div>
                <div class="copyrow"><input readonly class="pf-out" value="${link}"><button class="btn btn-dark sm pf-copy">Copy</button>
                  <a class="btn btn-ghost sm pf-wa" target="_blank" rel="noopener">WhatsApp</a><a class="btn btn-ghost sm pf-mail">Email</a></div>
              </div>
            </div>`}
            ${def.kind === 'callout' ? html`<div><h3>No emails</h3><p class="hint">Callouts are not emailed to anyone. The team works on them under the Callouts tab.</p></div>` : html`<div>
              <h3>Email submissions to</h3>
              <p class="hint">Every ${def.title} that is submitted is emailed as a PDF to these people (usually the project managers). One address per line.</p>
              <form data-api="/api/admin/forms/${def.slug}/recipients" data-ok="Recipients saved" data-done="reload">
                <textarea name="emails" rows="5" placeholder="pm@tallysolutions.co.za">${recipients.join('\n')}</textarea>
                <p class="form-msg"></p>
                <button class="btn btn-primary sm" type="submit">Save recipients</button>
              </form>
              ${!recipients.length ? html`<p class="warn-text">No one is set yet: submissions are saved but not emailed.</p>` : ''}
            </div>`}
          </div>
        </section>`;
      }),
    );
    return sendPage(reply, adminPage({ title: 'Form settings', kicker: 'Manager portal', active: 'manager', user, body: html`<div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a></div>${cards}<p class="muted">New form types are added by the developer. Each one appears here automatically.</p>` }));
  });

  // ------------------------------------------------------------------ users
  app.get('/admin/users', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    // Users is a Manager portal card: only the manager and the developer open it.
    if (!canManageUsers(user)) return reply.redirect('/admin/portal');
    const users = (await query(`SELECT id, name, email, job_title, active, is_developer, is_manager, is_super_manager, role, last_login_at, created_at FROM users ORDER BY active DESC, (role = 'technician'), name`)).rows;
    // Only the manager and the developer add users or change access; everyone else sees the list only.
    const admin = canManageUsers(user);
    // Two boxes: users (with any extra roles, e.g. developer or manager) and technicians.
    const staff = users.filter((u) => u.role !== 'technician');
    const mgrCount = users.filter((u) => u.is_manager && u.active).length;
    const techs = users.filter((u) => u.role === 'technician');
    const rolePills = (u: (typeof users)[number]) =>
      u.role === 'technician'
        ? html`<span class="pill tech">Service Provider</span>`
        : u.is_developer || u.is_manager || u.is_super_manager
          ? html`${u.is_super_manager ? html`<span class="pill mgr">Manager</span>` : ''}${u.is_manager ? html`<span class="pill mgr">Portal Admin</span>` : ''}${u.is_developer ? html`<span class="pill dev">Developer</span>` : ''}`
          : html`<span class="pill">Tally Employee</span>`;
    const row = (u: (typeof users)[number]) => html`<tr class="${u.active ? '' : 'dim'}"><td>${admin ? html`<a class="user-link" href="/admin/users/${u.id}/edit"><b>${u.name}</b></a>` : html`<b>${u.name}</b>`}${u.id === user.id ? html` <span class="pill">You</span>` : ''}${u.job_title ? html`<small class="job">${u.job_title}</small>` : ''}<span class="show-sm roles">${rolePills(u)}</span></td><td class="hide-sm">${u.email}</td>
            <td class="roles hide-sm">${rolePills(u)}</td>
            <td class="hide-sm">${u.active ? html`<span class="pill ok">Active</span>` : html`<span class="pill">Disabled</span>`}</td><td class="nowrap hide-sm">${fmtDateTime(u.last_login_at)}</td>
            <td class="nowrap user-acts">${u.id === user.id ? html`<a class="btn btn-ghost btn-sm" href="/admin/account" title="Change password" aria-label="Change password">${icon('key')}<span class="pw-text">Change password</span></a>` : ''}${
              admin ? html`<a class="btn btn-dark btn-sm" href="/admin/users/${u.id}/edit">${icon('edit')}Edit</a>` : ''
            }</td></tr>`;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a></div>
      <section class="card user-box">
        <div class="card-h"><h2>Tally Employees</h2><span class="pill">${staff.length}</span></div>
        <p class="hint">Project managers and office staff. They can do everything in the backend, except that only the <b>developer</b> updates the status of development suggestions,
          the <b>developer</b> always has every right, the <b>Manager</b> has every Manager portal right and chooses which cards each <b>Portal Admin</b> gets (Manager portal › Manager Portal Rights), and only the developer, the Manager and Portal Admins with the Users right add users or change anyone's access. There is one developer, one Manager and up to ${MAX_MANAGERS} Portal Admins (now ${mgrCount}); they all stay Tally Employees. Add or remove a Portal Admin with <b>Edit</b>.</p>
        <div class="table-wrap"><table class="grid">
          <thead><tr><th>Name</th><th class="hide-sm">Email</th><th class="hide-sm">Roles</th><th class="hide-sm">Status</th><th class="hide-sm">Last sign-in</th><th></th></tr></thead>
          <tbody>${staff.length ? staff.map(row) : html`<tr><td colspan="6" class="empty">No Tally Employees yet.</td></tr>`}</tbody></table></div>
      </section>
      <section class="card user-box">
        <div class="card-h"><h2>Service Providers</h2><span class="pill tech">${techs.length}</span></div>
        <p class="hint">Service Providers see their Service Provider portal, their own submissions (site reports included), the callouts they are added to, the projects they are on, and Forms &amp; Links. They save site reports as they go, Submit when done, and a Tally Employee makes the final submit.</p>
        <div class="table-wrap"><table class="grid">
          <thead><tr><th>Name</th><th class="hide-sm">Email</th><th class="hide-sm">Access</th><th class="hide-sm">Status</th><th class="hide-sm">Last sign-in</th><th></th></tr></thead>
          <tbody>${techs.length ? techs.map(row) : html`<tr><td colspan="6" class="empty">No service providers yet. Add one below and choose Service Provider.</td></tr>`}</tbody></table></div>
      </section>
      ${admin ? html`<section class="card narrow">
        <h2>Add a user</h2>
        <form data-api="/api/admin/users" data-done="reload" data-ok="User added" class="stack-form">
          <label class="fld"><span>Name</span><input name="name" required maxlength="100"></label>
          <label class="fld"><span>Email</span><input name="email" type="email" required></label>
          <label class="fld"><span>Job title <small class="muted">(optional)</small></span><input name="job_title" maxlength="100" placeholder="e.g. Project manager"></label>
          <label class="fld"><span>Access</span><select name="role">
            <option value="user">Tally Employee: everything in the backend</option>
            <option value="technician">Service Provider: their own portal, submissions, callouts and projects, and Forms &amp; Links</option></select></label>
          <label class="fld"><span>Temporary password</span><input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
          <label class="fld"><span>Confirm temporary password</span><input type="password" data-match="password" required autocomplete="new-password"></label>
          <p class="hint">Give them this password; they can change it under their name at the top right.</p>
          <p class="form-msg"></p>
          <button class="btn btn-primary" type="submit">Add user</button>
        </form>
      </section>` : ''}`;
    return sendPage(reply, adminPage({ title: 'Users', kicker: 'Manager portal', active: 'manager', user, body }));
  });

  // ------------------------------------------------------------------ edit a user (manager and developer only)
  app.get<{ Params: { id: string } }>('/admin/users/:id/edit', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    if (!canManageUsers(user)) return reply.redirect('/admin/users');
    const u = /^[0-9a-f-]{36}$/i.test(req.params.id)
      ? await one<{ id: string; name: string; email: string; job_title: string; active: boolean; is_developer: boolean; is_manager: boolean; is_super_manager: boolean; role: string; last_login_at: Date | null; created_at: Date }>(
          'SELECT id, name, email, job_title, active, is_developer, is_manager, is_super_manager, role, last_login_at, created_at FROM users WHERE id = $1',
          [req.params.id],
        )
      : null;
    if (!u) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/users">Users</a></p>');
    const me = u.id === user.id;
    const first = u.name.split(' ')[0];
    // Only the Super Manager themselves or the developer change the Super Manager's account.
    if (u.is_super_manager && !me && !user.isSuperManager && !user.isDeveloper) return reply.redirect('/admin/users');
    // The developer is above everyone: nobody else edits the developer's account.
    if (u.is_developer && !me && !user.isDeveloper) return reply.redirect('/admin/users');
    const special = u.is_developer || u.is_manager || u.is_super_manager;
    const managers = await listManagers();
    const full = managers.length >= MAX_MANAGERS;
    const sup = await superManager();
    const lastOne = u.is_manager && managers.length <= 1 && !sup;
    const mgrList = joinNames(managers.map((m) => (m.id === user.id ? 'you' : m.name)), 'nobody yet');
    // Add or remove the manager role (anyone with manager rights; also on your own page, to step down).
    const managerControl = !canManageUsers(user) || !u.active || u.role === 'technician' || u.is_super_manager
      ? ''
      : u.is_manager
        ? html`<div class="mgr-role"><p class="hint">Portal Admins: <b>${managers.length} of ${MAX_MANAGERS}</b> (${mgrList}).</p>${lastOne
            ? html`<p class="hint">${me ? 'You are' : `${first} is`} the only Portal Admin. Add another Portal Admin before removing this role.</p>`
            : html`<button class="btn btn-ghost" data-api="/api/admin/users/${u.id}/manager" data-body='${raw(JSON.stringify({ on: false }))}' data-confirm="Remove ${me ? 'yourself' : u.name.replace(/"/g, '')} as Portal Admin? ${me ? 'You' : 'They'} will no longer accept or deny leave and overtime or see the Manager portal${me && user.isDeveloper ? ' (as developer you keep these rights)' : ''}." data-done="${me && !user.isDeveloper ? '/admin/portal' : 'reload'}" data-ok="Portal Admin removed">Remove Portal Admin role</button>`}</div>`
        : html`<div class="mgr-role"><p class="hint">Portal Admins: <b>${managers.length} of ${MAX_MANAGERS}</b> (${mgrList}).${full ? ` That is the most there can be. Remove one before adding ${first}.` : ''}</p>${full
            ? ''
            : html`<button class="btn btn-ghost" data-api="/api/admin/users/${u.id}/manager" data-body='${raw(JSON.stringify({ on: true }))}' data-confirm="Make ${u.name.replace(/"/g, '')} a Portal Admin too? They start with every Manager portal card; the Manager can untick cards under Manager Portal Rights. The other Portal Admins keep their rights." data-done="reload" data-ok="Portal Admin added">Add as Portal Admin</button>`}</div>`;
    // Super Manager: one person with every right. Handed over (or removed) by the Super Manager or the developer.
    const superControl = !canSetRights(user) || !u.active || u.role === 'technician'
      ? ''
      : u.is_super_manager
        ? html`<div class="mgr-role"><p class="hint">${me ? 'You are' : `${first} is`} the <b>Manager</b>: every Manager portal card, and sets Manager Portal Rights.</p>${user.isDeveloper ? html`<button class="btn btn-ghost" data-api="/api/admin/users/${u.id}/super-manager" data-body='${raw(JSON.stringify({ on: false }))}' data-confirm="Remove ${me ? 'yourself' : u.name.replace(/"/g, '')} as Manager? Nobody will be Manager until you choose someone." data-done="reload" data-ok="Manager removed">Remove Manager role</button>` : ''}</div>`
        : html`<div class="mgr-role"><p class="hint">Manager: <b>${sup ? (sup.id === user.id ? 'you' : sup.name) : 'nobody yet'}</b>.</p><button class="btn btn-ghost" data-api="/api/admin/users/${u.id}/super-manager" data-body='${raw(JSON.stringify({ on: true }))}' data-confirm="Make ${u.name.replace(/"/g, '')} the Manager? ${sup ? `${sup.id === user.id ? 'You' : sup.name.replace(/"/g, '')} will no longer be Manager. ` : ''}${u.is_manager ? `${first} leaves their Portal Admin slot. ` : ''}The Manager has every right and chooses each Portal Admin's cards." data-done="reload" data-ok="Manager changed">Make Manager</button></div>`;
    const roleText = u.role === 'technician' ? 'Service Provider: the Service Provider portal, their own submissions, the callouts they are added to, their projects, and Forms & Links.' : 'Tally Employee: everything in the backend, and the Employee portal.';
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/users">← Users</a></div>
      <div class="edit-user">
        <section class="card">
          <h2>${icon('profile')} Details</h2>
          <form data-api="/api/admin/users/${u.id}/details" data-done="reload" data-ok="Saved" class="stack-form">
            <label class="fld"><span>Name</span><input name="name" value="${u.name}" required maxlength="100"></label>
            <label class="fld"><span>Email (signs in with this)</span><input name="email" type="email" value="${u.email}" required></label>
            <label class="fld"><span>Job title</span><input name="job_title" value="${u.job_title}" maxlength="100" placeholder="e.g. Project manager, Technician, Accountant"></label>
            <p class="hint">If you change the email, ${me ? 'you sign' : `${first} signs`} in with the new one from now on.</p>
            <p class="form-msg"></p>
            <button class="btn btn-primary" type="submit">Save details</button>
          </form>
        </section>

        <section class="card">
          <h2>${icon('key')} Password</h2>
          ${me
            ? html`<p class="hint">To change your own password you need your current one.</p><a class="btn btn-ghost" href="/admin/account">Change my password</a>`
            : html`<form data-api="/api/admin/users/${u.id}/password" data-ok="Password reset" data-reset class="stack-form">
                <p class="hint">Set a new password for ${first} without knowing the old one. ${first} is signed out everywhere and signs in with this one. Tell them what it is; they can change it later.</p>
                <label class="fld"><span>New password</span><input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
                <label class="fld"><span>Confirm new password</span><input type="password" data-match="password" required autocomplete="new-password"></label>
                <p class="form-msg"></p>
                <button class="btn btn-primary" type="submit">Reset password</button>
              </form>`}
        </section>

        <section class="card">
          <h2>${icon('manager')} Access</h2>
          <p><b>${u.role === 'technician' ? 'Service Provider' : 'Tally Employee'}</b>${u.is_super_manager ? html` <span class="pill mgr">Manager</span>` : ''}${u.is_manager ? html` <span class="pill mgr">Portal Admin</span>` : ''}${u.is_developer ? html` <span class="pill dev">Developer</span>` : ''} ${u.active ? html`<span class="pill ok">Active</span>` : html`<span class="pill">Disabled</span>`}</p>
          <p class="hint">${roleText} Last sign-in: ${fmtDateTime(u.last_login_at) || 'never'}. Added ${fmtDateTime(u.created_at)}.</p>
          ${superControl}
          ${managerControl}
          ${me
            ? html`<p class="hint">You can't change your own access${u.is_manager ? ' (other than stepping down as Portal Admin)' : ''}.</p>`
            : html`<div class="btn-row">
                ${special ? '' : u.role === 'technician'
                  ? html`<button class="btn btn-ghost" data-api="/api/admin/users/${u.id}/role" data-body='${raw(JSON.stringify({ role: 'user' }))}' data-confirm="Make ${u.name} a Tally Employee? They will see everything in the backend." data-done="reload" data-ok="Access changed">Make Tally Employee</button>`
                  : html`<button class="btn btn-ghost" data-api="/api/admin/users/${u.id}/role" data-body='${raw(JSON.stringify({ role: 'technician' }))}' data-confirm="Make ${u.name} a service provider? They will only see the site reports they started, the Service Provider portal and their projects." data-done="reload" data-ok="Access changed">Make service provider</button>`}
                ${user.isDeveloper && u.active && u.role !== 'technician' && !u.is_developer ? html`<button class="btn btn-ghost" data-api="/api/admin/users/${u.id}/developer" data-confirm="Make ${u.name} the developer? You will no longer be able to update the status of development suggestions." data-done="reload" data-ok="Developer changed">Make developer</button>` : ''}
                ${special && u.active ? '' : html`<button class="btn ${u.active ? 'btn-danger' : 'btn-ghost'}" data-api="/api/admin/users/${u.id}" data-body='${raw(JSON.stringify({ active: !u.active }))}' data-done="reload" data-ok="${u.active ? 'User disabled' : 'User enabled'}" ${u.active ? raw(`data-confirm="Disable ${u.name.replace(/"/g, '')}? They are signed out straight away and can't sign in until you enable them again."`) : ''}>${u.active ? 'Disable' : 'Enable'}</button>`}
              </div>
              ${special ? html`<p class="hint">${first} is ${joinNames([u.is_super_manager ? 'the Manager' : '', u.is_manager ? 'a Portal Admin' : '', u.is_developer ? 'the developer' : ''].filter(Boolean), '')}. ${joinNames([u.is_super_manager ? 'Hand the Manager role to someone else' : '', u.is_developer ? 'hand the developer role to someone else' : '', u.is_manager ? 'remove the Portal Admin role' : ''].filter(Boolean), '').replace(/^h/, 'H').replace(/^r/, 'R')} before you can disable, delete or make them a service provider.</p>` : ''}`}
        </section>

        ${me || special
          ? ''
          : html`<section class="card danger-zone">
              <h2>${icon('trash')} Delete user</h2>
              <p class="hint">Removes ${first}'s login for good, with their personal information, documents and certificates. Leave, overtime, submissions and suggestions they made are kept, with their name on them. To stop them signing in for now, use <b>Disable</b> instead.</p>
              <button class="btn btn-danger" data-api="/api/admin/users/${u.id}" data-method="DELETE" data-confirm="Delete ${u.name.replace(/"/g, '')} (${u.email}) for good? Their personal information, documents and certificates are deleted too. This cannot be undone." data-done="/admin/users" data-ok="User deleted">Delete ${first}</button>
            </section>`}
      </div>`;
    return sendPage(reply, adminPage({ title: `Edit ${u.name}`, kicker: 'Users', active: 'manager', user, body }));
  });

  // ------------------------------------------------------------------ settings
  app.get('/admin/settings', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const span = (await one<{ first: string | null; last: string | null; n: number }>(
      `SELECT to_char(min(created_at) AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS first,
              to_char(max(created_at) AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS last, count(*)::int AS n FROM submissions`,
    ))!;
    const niceDay = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
    const body = html`
      <section class="card narrow">
        <h2>Appearance</h2>
        <p class="hint">How the backend looks on this computer or phone. Each device remembers its own choice.</p>
        <div class="seg" role="radiogroup" aria-label="Appearance" data-theme-pick>
          <label><input type="radio" name="theme" value="light">${icon('sun')}Light</label>
          <label><input type="radio" name="theme" value="dark">${icon('moon')}Dark</label>
          <label><input type="radio" name="theme" value="system">${icon('monitor')}Same as device</label>
        </div>
      </section>
      <section class="card narrow">
        <h2>Submissions are kept</h2>
        <p class="hint">Submissions, their PDFs and their Excel rows are kept. Nothing is deleted automatically and there is no bulk clear.</p>
        <p>${span.n
          ? html`<b>${span.n}</b> submission${span.n === 1 ? '' : 's'} saved, from <b>${niceDay(span.first)}</b> to <b>${niceDay(span.last)}</b>.`
          : html`No submissions saved yet.`}</p>
      </section>
      ${addonSettingsCard(user)}
      <h2 class="sec-title" id="notifications">Notifications</h2>
      ${await notificationsBlock(user)}`;
    return sendPage(reply, adminPage({ title: 'Settings', active: 'settings', user, body, scripts: ['/assets/settings.js'] }));
  });

  // ------------------------------------------------------------------ audit
  // Portal version entries get a one-liner per release from src/lib/changelog.ts (worked out when
  // shown, so entries written before the changelog existed get them too).
  const versionChanges = (r: { action: string; detail: unknown }) => {
    if (r.action !== 'app.update' && r.action !== 'app.rollback' && r.action !== 'app.version') return '';
    const d = (typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail) as { from?: { version?: string } | null; to?: { version?: string } } | null;
    const to = d?.to?.version;
    if (!to) return '';
    const list = changesBetween(r.action === 'app.version' ? null : d?.from?.version, to);
    if (!list.length) return '';
    return html`<ul class="version-changes">${r.action === 'app.rollback' ? html`<li class="muted">Undone:</li>` : ''}${list.map((c) => html`<li><b>${c.version}</b> ${c.line}</li>`)}</ul>`;
  };
  app.get<{ Querystring: { page?: string } }>('/admin/audit', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    if (!can(user, 'audit')) return reply.redirect('/admin/portal');
    const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);
    const rows = (await query(`SELECT at, user_name, summary, ip, action, detail FROM audit_log ORDER BY at DESC LIMIT 101 OFFSET ${(page - 1) * 100}`)).rows;
    const more = rows.length > 100;
    const body = html`<div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a><span class="muted">${appVersion ? `Portal version ${appVersion}${appCommit ? ` (${appCommit})` : ''}` : 'Portal version unknown'}</span></div><div class="table-wrap"><table class="grid">
      <thead><tr><th>When</th><th>Who</th><th>What</th><th>IP address</th></tr></thead>
      <tbody>${rows.slice(0, 100).map((r) => html`<tr><td class="nowrap">${fmtDateTime(r.at)}</td><td>${r.user_name}</td><td>${r.summary}${versionChanges(r)}</td><td class="muted">${r.ip ?? ''}</td></tr>`)}</tbody></table></div>
      <div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="?page=${page - 1}">← Newer</a>` : ''}${more ? html`<a class="btn btn-ghost" href="?page=${page + 1}">Older →</a>` : ''}</div>`;
    return sendPage(reply, adminPage({ title: 'Audit log', kicker: 'Manager portal', active: 'manager', user, body }));
  });

  // ------------------------------------------------------------------ password due (every 30 days)
  app.get<{ Querystring: { next?: string; done?: string } }>(CHANGE_PASSWORD_PAGE, async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const next = safeNext(req.query.next).startsWith(CHANGE_PASSWORD_PAGE) ? '/admin/portal' : safeNext(req.query.next);
    const row = await one<{ password_changed_at: Date | null }>('SELECT password_changed_at FROM users WHERE id = $1', [user.id]);
    const changedAt = row?.password_changed_at ?? null;
    if (!user.mustChangePassword) {
      // Nothing due: straight on, unless they have just changed it (then say when the next change is due).
      if (!req.query.done || !changedAt) return reply.redirect(next);
      const due = nextChangeDue(changedAt);
      return sendPage(reply, changePasswordPage({ name: user.name, email: user.email, next, days: maxAgeText(), due: due ? longDate(due) : '', done: '1', firstTime: false }));
    }
    return sendPage(reply, changePasswordPage({ name: user.name, email: user.email, next, days: maxAgeText(), firstTime: !changedAt }));
  });

  // ------------------------------------------------------------------ account
  app.get('/admin/account', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const pw = await one<{ password_changed_at: Date | null }>('SELECT password_changed_at FROM users WHERE id = $1', [user.id]);
    const changedAt = pw?.password_changed_at ?? null;
    const due = changedAt ? nextChangeDue(changedAt) : null;
    const ageNote = config.passwordMaxAgeDays > 0
      ? html`<p class="hint">${changedAt ? html`Password last changed on <b>${longDate(changedAt)}</b>. ` : ''}${due ? html`You will be asked to change it again on <b>${longDate(due)}</b> (every ${maxAgeText()}).` : html`You will be asked to change it at your next sign-in, then every ${maxAgeText()}.`}</p>`
      : '';
    const body = html`<section class="card narrow">
      <p><b>${user.name}</b><br><span class="muted">${user.email}</span></p>
      <h2>Change your password</h2>
      ${ageNote}
      <form data-api="/api/auth/password" data-ok="Password changed" data-done="reload" data-reset class="stack-form">
        <label class="fld"><span>Current password</span><input name="current" type="password" required autocomplete="current-password"></label>
        <label class="fld"><span>New password</span><input name="next" type="password" required minlength="10" autocomplete="new-password"></label>
        <label class="fld"><span>Confirm new password</span><input type="password" data-match="next" required autocomplete="new-password"></label>
        <p class="hint">At least 10 characters, different from your current password. Type the new password twice to make sure it is right. Your other devices are signed out.</p>
        <p class="form-msg"></p>
        <button class="btn btn-primary" type="submit">Change password</button>
      </form></section>`;
    return sendPage(reply, adminPage({ title: 'Your account', active: '', user, body }));
  });
}
