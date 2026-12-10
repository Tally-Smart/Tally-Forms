import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireDeveloper, requireUser, type SessionUser } from '../auth.js';
import { query, one } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, parse } from '../lib/errors.js';
import { html, raw } from '../lib/html.js';
import {
  KINDS, MAX_SCREENSHOTS, OPEN_STATUSES, PRIORITIES, STATUSES, STATUS_TONE, SUGGESTIONS_EXCEL_NAME,
  changeTargets, createSuggestion, decodeScreenshot, getSuggestion, newSuggestionSchema, reference, statusSchema, suggestionsWorkbook,
  updateStatus, type Screenshot, type Status, type SuggestionRow,
} from '../suggestions/model.js';
import { adminPage, fmtDateTime, icon, statCard } from '../views/layout.js';

// Suggestions: the backend-only third form, and the developer's tracker.

const PAGE_SIZE = 50;
const SCRIPTS = ['/assets/suggestions.js'];

function pageUser(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  if (req.user) return req.user;
  void reply.redirect(`/admin/login?next=${encodeURIComponent(req.url)}${req.sessionIdleExpired ? '&idle=1' : ''}`);
  return null;
}

function send(reply: FastifyReply, page: string) {
  return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(page);
}

export function statusPill(status: Status) {
  return html`<span class="pill ${STATUS_TONE[status]}">${STATUSES[status]}</span>`;
}

function priorityPill(p: string) {
  return html`<span class="prio prio-${p.toLowerCase()}">${p}</span>`;
}

/** The submitter may take back their own suggestion until the developer starts on it; the developer may delete any. */
function canDelete(user: SessionUser, s: SuggestionRow): boolean {
  return user.isDeveloper || (s.submitted_by === user.id && s.status === 'new');
}

const what = (s: SuggestionRow) => (s.kind === 'change' ? `Change: ${s.form_name}` : KINDS.new_form);

const VIEWS = {
  open: { label: 'Open', statuses: OPEN_STATUSES },
  implemented: { label: 'Implemented', statuses: ['implemented'] as Status[] },
  declined: { label: 'Declined', statuses: ['declined'] as Status[] },
  all: { label: 'All', statuses: Object.keys(STATUSES) as Status[] },
};
type View = keyof typeof VIEWS;

export default async function suggestionRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ list / tracker
  app.get<{ Querystring: { view?: string; kind?: string; q?: string; page?: string } }>('/admin/suggestions', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const view: View = (req.query.view ?? '') in VIEWS ? (req.query.view as View) : 'open';
    const kind = req.query.kind === 'new_form' || req.query.kind === 'change' ? req.query.kind : '';
    const q = (req.query.q ?? '').trim().slice(0, 100);
    const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);

    const params: unknown[] = [VIEWS[view].statuses];
    const where = ['s.status = ANY($1::text[])'];
    if (kind) {
      params.push(kind);
      where.push(`s.kind = $${params.length}`);
    }
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
    if (words.length) {
      params.push(words);
      where.push(`lower(concat_ws(' ', 'sg-' || lpad(s.number::text, 3, '0'), s.title, s.description, s.form_name, s.submitted_by_name, s.developer_note, s.released_in)) ILIKE ALL ($${params.length}::text[])`);
    }
    const w = where.join(' AND ');
    const total = (await query<{ n: number }>(`SELECT count(*)::int AS n FROM suggestions s WHERE ${w}`, params)).rows[0].n;
    const rows = (
      await query<SuggestionRow>(
        `SELECT s.*, (SELECT count(*)::int FROM suggestion_files f WHERE f.suggestion_id = s.id) AS files
           FROM suggestions s WHERE ${w}
          ORDER BY array_position(ARRAY['new','in_progress','under_review','planned','implemented','declined'], s.status),
                   array_position(ARRAY['High','Medium','Low'], s.priority), s.created_at DESC
          LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
        params,
      )
    ).rows;
    const c = (
      await query<{ total: number; open: number; fresh: number; implemented: number; declined: number; mine: number }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status = ANY($1::text[]))::int AS open,
                count(*) FILTER (WHERE status = 'new')::int AS fresh,
                count(*) FILTER (WHERE status = 'implemented')::int AS implemented,
                count(*) FILTER (WHERE status = 'declined')::int AS declined,
                count(*) FILTER (WHERE submitted_by = $2)::int AS mine
           FROM suggestions`,
        [OPEN_STATUSES, user.id],
      )
    ).rows[0];
    const viewCount: Record<View, number> = { open: c.open, implemented: c.implemented, declined: c.declined, all: c.total };
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const qs = (o: Record<string, string>) => `?${new URLSearchParams({ view, kind, q, ...o })}`;
    const developer = (await one<{ name: string }>('SELECT name FROM users WHERE is_developer'))?.name;

    const tracker = (s: SuggestionRow) =>
      user.isDeveloper
        ? html`<select class="track tone-${STATUS_TONE[s.status]}" data-id="${s.id}" aria-label="Status of ${reference(s.number)}">${(Object.keys(STATUSES) as Status[]).map(
            (k) => html`<option value="${k}"${k === s.status ? raw(' selected') : ''}>${STATUSES[k]}</option>`,
          )}</select>`
        : statusPill(s.status);

    const body = html`
      <div class="stats">
        ${statCard({ value: c.open, label: 'Open', sub: c.total ? `of ${c.total} suggestions` : 'nothing suggested yet', part: c.open, whole: Math.max(c.total, 1), tone: 'amber' })}
        ${statCard({ value: c.fresh, label: 'New', sub: c.fresh ? 'waiting for the developer' : 'all looked at', part: c.fresh, whole: Math.max(c.total, 1), tone: c.fresh ? 'red' : 'grey' })}
        ${statCard({ value: c.implemented, label: 'Implemented', sub: 'live in Tally Forms', part: c.implemented, whole: Math.max(c.total, 1), tone: 'green' })}
        ${statCard({ value: c.mine, label: 'Yours', sub: 'suggestions you made', part: c.mine, whole: Math.max(c.total, 1), tone: 'grey' })}
      </div>
      <p class="hint">Suggest a new form, or a change to one we already have. ${developer ? html`<b>${developer}</b> (developer) reviews each suggestion and updates its status here.` : 'The developer reviews each suggestion and updates its status here.'}
        Suggestions are only seen in the backend and are not emailed.</p>
      <div class="tabs">${(Object.keys(VIEWS) as View[]).map(
        (v) => html`<a href="${qs({ view: v, page: '1' })}" class="${v === view ? 'on' : ''}">${VIEWS[v].label}<i>${viewCount[v]}</i></a>`,
      )}</div>
      <form class="filters" method="get" action="/admin/suggestions">
        <input type="hidden" name="view" value="${view}">
        <label class="fld grow"><span>Search</span><input name="q" value="${q}" placeholder="Title, description, form, person, SG-001…"></label>
        <label class="fld"><span>Type</span><select name="kind"><option value="">All types</option>${(Object.keys(KINDS) as (keyof typeof KINDS)[]).map(
          (k) => html`<option value="${k}"${k === kind ? raw(' selected') : ''}>${KINDS[k]}</option>`,
        )}</select></label>
        <button class="btn btn-dark" type="submit">Search</button>
        ${q || kind ? html`<a class="btn btn-ghost" href="/admin/suggestions?view=${view}">Clear</a>` : ''}
        <span class="right"></span>
        <a class="btn btn-ghost" href="/admin/suggestions/excel" title="Every suggestion and its status">${icon('download')}Excel</a>
        <a class="btn btn-primary" href="/admin/suggestions/new">${icon('plus')}New suggestion</a>
      </form>
      <p class="muted">${total} ${total === 1 ? 'suggestion' : 'suggestions'}${q || kind ? ' match' : ''}</p>
      <div class="table-wrap"><table class="grid sugg">
        <thead><tr><th>Ref</th><th>Suggestion</th><th>Priority</th><th>Suggested by</th><th>Status</th><th>Released in</th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map(
                (s) => html`<tr data-href="/admin/suggestions/${s.id}">
                  <td><a class="ref" href="/admin/suggestions/${s.id}">${reference(s.number)}</a></td>
                  <td><b class="s-title">${s.title}</b><small class="muted s-what">${what(s)}${s.files ? html` · ${s.files} screenshot${s.files === 1 ? '' : 's'}` : ''}${s.developer_note ? html` · developer note` : ''}</small></td>
                  <td>${priorityPill(s.priority)}</td>
                  <td>${s.submitted_by_name}<small class="muted s-what">${fmtDateTime(s.created_at)}</small></td>
                  <td class="nowrap">${tracker(s)}</td>
                  <td class="nowrap">${s.released_in || html`<span class="muted">—</span>`}</td></tr>`,
              )
            : html`<tr><td colspan="6" class="empty">No ${view === 'all' ? '' : VIEWS[view].label.toLowerCase() + ' '}suggestions${q || kind ? ' match your search' : ' yet'}. <a href="/admin/suggestions/new">Make a suggestion</a></td></tr>`
        }</tbody></table></div>
      ${pages > 1 ? html`<div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="${qs({ page: String(page - 1) })}">← Previous</a>` : ''}<span>Page ${page} of ${pages}</span>${page < pages ? html`<a class="btn btn-ghost" href="${qs({ page: String(page + 1) })}">Next →</a>` : ''}</div>` : ''}`;
    return send(reply, adminPage({ title: 'Development suggestions', active: 'suggestions', user, body, scripts: SCRIPTS }));
  });

  // ------------------------------------------------------------------ new suggestion (the form)
  app.get('/admin/suggestions/new', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/suggestions">← Suggestions</a></div>
      <form class="sugg-form" data-api="/api/admin/suggestions" data-custom data-ok="Thanks! Your suggestion was sent to the developer" data-done="/admin/suggestions/{id}">
        <section class="card">
          <h2>What would you like?</h2>
          <div class="kind-pick">
            <label class="kind"><input type="radio" name="kind" value="new_form" required><span><b>${KINDS.new_form}</b><small>A form we don't have yet, e.g. a site survey or a fault report.</small></span></label>
            <label class="kind"><input type="radio" name="kind" value="change" required><span><b>${KINDS.change}</b><small>Something to add, fix or improve on a form we already use.</small></span></label>
          </div>
          <label class="fld form-target" hidden><span>Which form?</span><select name="form_name"><option value=""></option>${changeTargets().map((t) => html`<option>${t}</option>`)}</select></label>
        </section>
        <section class="card">
          <h2>Your suggestion</h2>
          <div class="stack-form wide">
            <label class="fld"><span>Title</span><input name="title" required minlength="3" maxlength="150" placeholder="Short summary, e.g. Add a photo section to Sign-off"></label>
            <label class="fld"><span>Description</span><textarea name="description" rows="7" required minlength="10" maxlength="10000"
              placeholder="What should it do, who uses it and why? For a change: what happens now and what should happen instead."></textarea></label>
            <div class="fld"><span>Priority</span><div class="radios">${PRIORITIES.map(
              (p) => html`<label><input type="radio" name="priority" value="${p}"${p === 'Medium' ? raw(' checked') : ''} required> ${p}</label>`,
            )}</div></div>
          </div>
        </section>
        <section class="card">
          <h2>Screenshots</h2>
          <p class="hint">Screenshots help the developer see exactly what you mean. Add up to ${MAX_SCREENSHOTS}: choose files, drag them here, or copy a screenshot and paste it with <b>Ctrl+V</b>. On a phone you can take a photo.</p>
          <div class="shots" data-max="${MAX_SCREENSHOTS}">
            <label class="shot-add" tabindex="0"><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>${icon('plus')}<span>Add screenshots</span><small>or drop / paste here</small></label>
          </div>
        </section>
        <p class="form-msg"></p>
        <div class="review-actions"><a class="btn btn-ghost" href="/admin/suggestions">Cancel</a><button class="btn btn-primary" type="submit">Send suggestion</button></div>
      </form>`;
    return send(reply, adminPage({ title: 'New suggestion', kicker: 'Development suggestions', active: 'suggestions', user, body, scripts: SCRIPTS }));
  });

  // ------------------------------------------------------------------ one suggestion
  app.get<{ Params: { id: string } }>('/admin/suggestions/:id', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const s = await getSuggestion(req.params.id);
    if (!s) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/suggestions">Development suggestions</a></p>');
    const files = (await query<{ id: string; name: string }>('SELECT id, name FROM suggestion_files WHERE suggestion_id = $1 ORDER BY position', [s.id])).rows;
    const events = (await query<{ at: Date; user_name: string; status: Status; note: string; released_in: string }>('SELECT at, user_name, status, note, released_in FROM suggestion_events WHERE suggestion_id = $1 ORDER BY at, id', [s.id])).rows;
    const ref = reference(s.number);

    const trackerCard = user.isDeveloper
      ? html`<form data-api="/api/admin/suggestions/${s.id}/status" data-ok="Tracker updated" data-done="reload" class="stack-form">
          <label class="fld"><span>Status</span><select name="status">${(Object.keys(STATUSES) as Status[]).map(
            (k) => html`<option value="${k}"${k === s.status ? raw(' selected') : ''}>${STATUSES[k]}</option>`,
          )}</select></label>
          <label class="fld"><span>Released in (version)</span><input name="released_in" value="${s.released_in}" maxlength="30" placeholder="e.g. v0.1.11"></label>
          <label class="fld"><span>Developer note</span><textarea name="note" rows="5" maxlength="5000" placeholder="What you decided, what was done, or why it was declined. Everyone can read this.">${s.developer_note}</textarea></label>
          <p class="form-msg"></p>
          <button class="btn btn-primary" type="submit">Update tracker</button>
        </form>`
      : html`<div class="track-view">
          <div><span>Status</span>${statusPill(s.status)}</div>
          ${s.released_in ? html`<div><span>Released in</span><b>${s.released_in}</b></div>` : ''}
          <div><span>Developer note</span>${s.developer_note ? html`<p class="pre">${s.developer_note}</p>` : html`<p class="muted">No note yet.</p>`}</div>
          <p class="hint">Only the developer can change the status.</p>
        </div>`;

    const body = html`
      <div class="toolbar">
        <a class="btn btn-ghost" href="/admin/suggestions">← Suggestions</a>
        <span class="grow"></span>
        ${canDelete(user, s) ? html`<button class="btn btn-danger" data-api="/api/admin/suggestions/${s.id}" data-method="DELETE" data-confirm="Delete ${ref} and its screenshots permanently?" data-done="/admin/suggestions">Delete</button>` : ''}
      </div>
      <div class="sugg-cols">
        <div>
          <div class="info">
            <div><span>Type</span><b>${KINDS[s.kind]}</b>${s.form_name ? html`<small>${s.form_name}</small>` : ''}</div>
            <div><span>Priority</span>${priorityPill(s.priority)}</div>
            <div><span>Suggested by</span><b>${s.submitted_by_name}</b><small>${fmtDateTime(s.created_at)}</small></div>
          </div>
          <section class="card">
            <h2>Description</h2>
            <p class="pre">${s.description}</p>
          </section>
          <section class="card">
            <h2>Screenshots</h2>
            ${files.length
              ? html`<div class="gallery">${files.map(
                  (f) => html`<a href="/admin/suggestions/${s.id}/files/${f.id}" target="_blank" rel="noopener" title="${f.name}"><img src="/admin/suggestions/${s.id}/files/${f.id}" alt="${f.name}" loading="lazy"></a>`,
                )}</div>`
              : html`<p class="muted">No screenshots were added.</p>`}
          </section>
        </div>
        <aside>
          <section class="card tracker">
            <div class="card-h"><h2>Tracker</h2><span class="right">${statusPill(s.status)}</span></div>
            ${trackerCard}
          </section>
          <section class="card">
            <h2>History</h2>
            <ol class="history">${events.map(
              (e) => html`<li><span class="dot tone-${STATUS_TONE[e.status]}"></span><div><b>${STATUSES[e.status]}</b> <small class="muted">${e.user_name} · ${fmtDateTime(e.at)}</small>
                ${e.released_in ? html`<small class="h-note">Released in ${e.released_in}</small>` : ''}${e.note && e.note !== 'Suggested' ? html`<small class="h-note pre">${e.note}</small>` : ''}</div></li>`,
            )}</ol>
          </section>
        </aside>
      </div>`;
    return send(reply, adminPage({ title: `${ref} · ${s.title}`, kicker: 'Development suggestions', active: 'suggestions', user, body, scripts: SCRIPTS }));
  });

  app.get<{ Params: { id: string; fid: string } }>('/admin/suggestions/:id/files/:fid', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id) || !/^[0-9a-f-]{36}$/i.test(req.params.fid)) return reply.status(404).send('Not found');
    const f = await one<{ mime: string; name: string; bytes: Buffer }>('SELECT mime, name, bytes FROM suggestion_files WHERE id = $1 AND suggestion_id = $2', [req.params.fid, req.params.id]);
    if (!f) return reply.status(404).send('Not found');
    return reply
      .type(f.mime)
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'private, max-age=86400')
      .header('content-disposition', `inline; filename="${f.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"`)
      .send(f.bytes);
  });

  app.get('/admin/suggestions/excel', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const buf = Buffer.from(await (await suggestionsWorkbook()).xlsx.writeBuffer());
    await audit(req, { action: 'suggestion.excel', summary: `${user.name} downloaded the suggestions Excel workbook` });
    return reply
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="${SUGGESTIONS_EXCEL_NAME}"`)
      .header('cache-control', 'no-store')
      .send(buf);
  });

  // ------------------------------------------------------------------ API
  app.post('/api/admin/suggestions', async (req) => {
    const user = requireUser(req);
    const body = parse(newSuggestionSchema, req.body);
    const shots: Screenshot[] = [];
    for (const [i, s] of body.screenshots.entries()) {
      const r = decodeScreenshot(s.name || `Screenshot ${i + 1}`, s.data);
      if (typeof r === 'string') throw new HttpError(400, r);
      shots.push(r);
    }
    const s = await createSuggestion(body, shots, user);
    await audit(req, { action: 'suggestion.create', summary: `Suggested ${reference(s.number)}: ${s.title}`, detail: { kind: s.kind, form: s.form_name, screenshots: shots.length } });
    return { ok: true, id: s.id, reference: reference(s.number) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/suggestions/:id/status', async (req) => {
    const user = requireDeveloper(req);
    const s = await getSuggestion(req.params.id);
    if (!s) throw new HttpError(404, 'Suggestion not found');
    const next = parse(statusSchema, req.body);
    const done = await updateStatus(s, next, user.name);
    const parts = [s.status !== done.status ? `${STATUSES[s.status]} → ${STATUSES[done.status]}` : '', s.developer_note !== done.developer_note ? 'note updated' : '', s.released_in !== done.released_in ? `released in ${done.released_in || '(none)'}` : '']
      .filter(Boolean)
      .join(', ');
    await audit(req, { action: 'suggestion.status', summary: `Tracker ${reference(s.number)}: ${parts || 'saved, no change'}` });
    return { ok: true, status: done.status, label: STATUSES[done.status], tone: STATUS_TONE[done.status] };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/suggestions/:id', async (req) => {
    const user = requireUser(req);
    const s = await getSuggestion(req.params.id);
    if (!s) throw new HttpError(404, 'Suggestion not found');
    if (!canDelete(user, s)) throw new HttpError(403, 'Only the developer can delete this suggestion (you can delete your own while it is still New)');
    await query('DELETE FROM suggestions WHERE id = $1', [s.id]);
    await audit(req, { action: 'suggestion.delete', summary: `Deleted suggestion ${reference(s.number)}: ${s.title}` });
    return { ok: true };
  });
}
