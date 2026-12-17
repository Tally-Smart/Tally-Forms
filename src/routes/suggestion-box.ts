import type { FastifyInstance, FastifyReply } from 'fastify';
import type { z } from 'zod';
import { can, requireStaff } from '../auth.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { listManagers, joinNames, managersLabel } from '../leave/model.js';
import {
  ANONYMOUS, CATEGORIES, LIST_SELECT, STATUSES, STATUS_TONE, addComment, commentSchema, comments, createSuggestion, emailBox, getSuggestion, markSeen,
  newSuggestionSchema, reference, type BoxRow, type BoxStatus,
} from '../suggestion-box/model.js';
import { adminPage, fmtDateTime, statCard } from '../views/layout.js';
import { sendPage, staffPageUser } from '../lib/pages.js';

// Suggestion box: employees post from the Employee portal; only the manager sees the suggestions (Manager
// portal card) and can comment back. Anonymous suggestions never show the sender's name to the manager.

const PAGE_SIZE = 50;

function check<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, r.error.issues[0].message);
  return r.data;
}

export const boxPill = (status: BoxStatus) => html`<span class="pill ${STATUS_TONE[status]}">${STATUSES[status]}</span>`;

const VIEWS = {
  open: { label: 'Open', statuses: ['new', 'considering', 'planned'] as BoxStatus[] },
  done: { label: 'Done', statuses: ['done'] as BoxStatus[] },
  declined: { label: 'Not taken further', statuses: ['declined'] as BoxStatus[] },
  all: { label: 'All', statuses: Object.keys(STATUSES) as BoxStatus[] },
};
type View = keyof typeof VIEWS;

/** The "Suggestion Box" dropdown on the Employee portal: the employee's own suggestions (the form page only has the form). */
export async function mySuggestionsBox(userId: string) {
  const mine = (await query<BoxRow>(`SELECT ${LIST_SELECT} WHERE s.user_id = $1 ORDER BY s.created_at DESC LIMIT 200`, [userId])).rows;
  const mgrName = joinNames((await listManagers('suggestion_box')).map((m) => m.name));
  return html`<details class="card pdrop">
        <summary class="card-h pdrop-h"><h2>Suggestion Box</h2><span class="right muted">${mine.length} sent</span><span class="pdrop-chev" aria-hidden="true"></span></summary>
        <div class="pdrop-b">
        <div class="table-wrap"><table class="grid leave">
          <thead><tr><th>Ref</th><th>Title</th><th>About</th><th>Sent</th><th>Status</th><th>Comments</th></tr></thead>
          <tbody>${
            mine.length
              ? mine.map(
                  (s) => html`<tr data-href="/admin/suggestion-box/${s.id}">
                    <td><a class="ref" href="/admin/suggestion-box/${s.id}">${reference(s.number)}</a></td>
                    <td><b>${s.title}</b>${s.anonymous ? html` <span class="pill">Anonymous</span>` : ''}</td>
                    <td>${CATEGORIES[s.category]}</td>
                    <td class="nowrap">${fmtDateTime(s.created_at)}</td>
                    <td class="nowrap">${boxPill(s.status)}</td>
                    <td>${s.comment_count ? html`<span class="pill wait">${s.comment_count} from ${mgrName.split(' ')[0]}</span>` : html`<span class="muted">—</span>`}</td></tr>`,
                )
              : html`<tr><td colspan="6" class="empty">You haven't sent a suggestion yet.</td></tr>`
          }</tbody></table></div>
        </div>
      </details>`;
}

const notFound = (reply: FastifyReply) => reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/portal">Employee portal</a></p>');

export default async function suggestionBoxRoutes(app: FastifyInstance) {
  const logError = (e: unknown, m: string) => app.log.error(e, m);
  const emailNote = (status: string, who: string) =>
    status === 'sent' ? `Emailed to ${who}.` : status === 'not_configured' ? 'Email is not set up, so nobody was emailed.' : status === 'no_address' ? `No email went out: there is no ${who}.` : `The email to ${who} could not be sent.`;

  // ------------------------------------------------------------------ Employee portal: form + my suggestions
  app.get('/admin/portal/suggestion-box', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const managers = await listManagers('suggestion_box');
    const mgrName = joinNames(managers.map((m) => m.name));
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal">← Employee portal</a></div>
      <form class="card" data-api="/api/admin/suggestion-box" data-done="/admin/suggestion-box/{id}" data-ok="Suggestion sent">
        <h2>New suggestion</h2>
        <p class="hint">An idea to make things better, or something that worries you. Only <b>${mgrName}</b>${managers.length ? (managers.length > 1 ? ' (managers) read it, and any of them' : ' (manager) reads it, and') : ' reads it, and'} can comment back to you here.</p>
        <div class="stack-form wide">
          <div class="row2">
            <label class="fld"><span>What is it about?</span><select name="category" required>
              <option value="">Choose…</option>
              ${(Object.keys(CATEGORIES) as (keyof typeof CATEGORIES)[]).map((k) => html`<option value="${k}">${CATEGORIES[k]}</option>`)}
            </select></label>
            <label class="fld"><span>Title</span><input name="title" required maxlength="150" placeholder="In a few words"></label>
          </div>
          <label class="fld"><span>Your suggestion</span><textarea name="body" rows="7" maxlength="5000" required placeholder="What would you change, and why? How would it help?"></textarea></label>
          <label class="co-check"><input type="checkbox" name="anonymous"> Send anonymously <small class="muted">(${mgrName} won't see your name. You still see it, and any comments, under Suggestion Box in your Employee portal.)</small></label>
          <p class="form-msg"></p>
          <div class="review-actions"><a class="btn btn-ghost" href="/admin/portal">Cancel</a><button class="btn btn-primary" type="submit">Send suggestion</button></div>
        </div>
      </form>`;
    return sendPage(reply, adminPage({ title: 'Suggestion box', kicker: 'Employee portal', active: 'portal', user, body }));
  });

  // ------------------------------------------------------------------ manager list
  app.get<{ Querystring: { view?: string; q?: string; page?: string } }>('/admin/suggestion-box', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!can(user, 'suggestion_box')) return reply.redirect('/admin/portal/suggestion-box');
    const view: View = (req.query.view ?? '') in VIEWS ? (req.query.view as View) : 'open';
    const q = (req.query.q ?? '').trim().slice(0, 100);
    const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);

    const params: unknown[] = [VIEWS[view].statuses];
    const where = ['s.status = ANY($1::text[])'];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
    if (words.length) {
      params.push(words);
      // The sender's name is only searchable when they did not send it anonymously.
      where.push(`lower(concat_ws(' ', 'sb-' || lpad(s.number::text, 3, '0'), CASE WHEN s.anonymous THEN 'anonymous' ELSE s.employee_name END, s.title, s.body)) ILIKE ALL ($${params.length}::text[])`);
    }
    const w = where.join(' AND ');
    const total = (await query<{ n: number }>(`SELECT count(*)::int AS n FROM box_suggestions s WHERE ${w}`, params)).rows[0].n;
    const rows = (await query<BoxRow>(`SELECT ${LIST_SELECT} WHERE ${w} ORDER BY (s.seen_at IS NULL) DESC, s.created_at DESC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`, params)).rows;
    const c = (
      await query<{ total: number; unseen: number; open: number; done: number; declined: number; anon: number }>(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE seen_at IS NULL)::int AS unseen,
                count(*) FILTER (WHERE status IN ('new', 'considering', 'planned'))::int AS open,
                count(*) FILTER (WHERE status = 'done')::int AS done, count(*) FILTER (WHERE status = 'declined')::int AS declined,
                count(*) FILTER (WHERE anonymous)::int AS anon FROM box_suggestions`,
      )
    ).rows[0];
    const viewCount: Record<View, number> = { open: c.open, done: c.done, declined: c.declined, all: c.total };
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const qs = (o: Record<string, string>) => `?${new URLSearchParams({ view, q, ...o })}`;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a></div>
      <div class="stats">
        ${statCard({ value: c.unseen, label: 'Not read yet', sub: c.unseen ? 'new since you last looked' : 'all read', part: c.unseen, whole: Math.max(c.total, 1), tone: c.unseen ? 'amber' : 'grey' })}
        ${statCard({ value: c.open, label: 'Open', sub: 'new, under consideration or planned', part: c.open, whole: Math.max(c.total, 1), tone: 'grey' })}
        ${statCard({ value: c.done, label: 'Done', sub: 'suggestions put into practice', part: c.done, whole: Math.max(c.total, 1), tone: 'green' })}
        ${statCard({ value: c.anon, label: 'Anonymous', sub: `of ${c.total} suggestion${c.total === 1 ? '' : 's'}`, part: c.anon, whole: Math.max(c.total, 1), tone: 'grey' })}
      </div>
      <p class="hint">Suggestions from employees. Only managers see this page. Open one to comment back or change its status; the employee is emailed and sees your comment in their Employee portal. Anonymous suggestions never show who sent them.</p>
      <div class="tabs">${(Object.keys(VIEWS) as View[]).map((v) => html`<a href="${qs({ view: v, page: '1' })}" class="${v === view ? 'on' : ''}">${VIEWS[v].label}<i>${viewCount[v]}</i></a>`)}</div>
      <form class="filters" method="get" action="/admin/suggestion-box">
        <input type="hidden" name="view" value="${view}">
        <label class="fld grow"><span>Search</span><input name="q" value="${q}" placeholder="Title, words in the suggestion, name, SB-001…"></label>
        <button class="btn btn-dark" type="submit">Search</button>
        ${q ? html`<a class="btn btn-ghost" href="/admin/suggestion-box?view=${view}">Clear</a>` : ''}
      </form>
      <p class="muted">${total} ${total === 1 ? 'suggestion' : 'suggestions'}${q ? ' match' : ''}</p>
      <div class="table-wrap"><table class="grid leave">
        <thead><tr><th>Ref</th><th>Title</th><th>From</th><th>About</th><th>Sent</th><th>Status</th><th>Comments</th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map(
                (s) => html`<tr data-href="/admin/suggestion-box/${s.id}" class="${s.seen_at ? '' : 'unread'}">
                  <td><a class="ref" href="/admin/suggestion-box/${s.id}">${reference(s.number)}</a></td>
                  <td><b>${s.title}</b>${s.seen_at ? '' : html` <span class="pill bad">Unread</span>`}</td>
                  <td>${s.anonymous ? html`<span class="muted">${ANONYMOUS}</span>` : s.employee_name}</td>
                  <td>${CATEGORIES[s.category]}</td>
                  <td class="nowrap">${fmtDateTime(s.created_at)}</td>
                  <td class="nowrap">${boxPill(s.status)}</td>
                  <td>${s.comment_count || html`<span class="muted">—</span>`}</td></tr>`,
              )
            : html`<tr><td colspan="7" class="empty">No ${view === 'all' ? '' : VIEWS[view].label.toLowerCase() + ' '}suggestions${q ? ' match your search' : ' yet'}.</td></tr>`
        }</tbody></table></div>
      ${pages > 1 ? html`<div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="${qs({ page: String(page - 1) })}">← Previous</a>` : ''}<span>Page ${page} of ${pages}</span>${page < pages ? html`<a class="btn btn-ghost" href="${qs({ page: String(page + 1) })}">Next →</a>` : ''}</div>` : ''}`;
    return sendPage(reply, adminPage({ title: 'Suggestion box', kicker: 'Manager portal', active: 'manager', user, body }));
  });

  // ------------------------------------------------------------------ one suggestion
  app.get<{ Params: { id: string } }>('/admin/suggestion-box/:id', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const s = await getSuggestion(req.params.id);
    const mine = !!s && s.user_id === user.id;
    if (!s || !(mine || can(user, 'suggestion_box'))) return notFound(reply);
    if (can(user, 'suggestion_box') && !mine) await markSeen(s.id);
    const [list, managers] = await Promise.all([comments(s.id), listManagers('suggestion_box')]);
    const ref = reference(s.number);
    // The manager (and the developer with manager rights) never sees an anonymous sender's name. The sender sees their own.
    const from = mine ? html`<b>You</b>${s.anonymous ? html`<small>Sent anonymously: ${managers.length > 1 ? "the managers don't" : "the manager doesn't"} see your name</small>` : html`<small>${s.employee_email}</small>`}` : s.anonymous ? html`<b>${ANONYMOUS}</b><small>The sender chose to hide their name</small>` : html`<b>${s.employee_name}</b><small>${s.employee_email}</small>`;
    const who = s.anonymous ? 'the sender' : s.employee_name.split(' ')[0];

    const commentForm = can(user, 'suggestion_box')
      ? html`<form data-api="/api/admin/suggestion-box/${s.id}/comment" data-done="reload" data-ok="Saved" class="stack-form">
          <label class="fld"><span>Status</span><select name="status">${(Object.keys(STATUSES) as BoxStatus[]).map((k) => html`<option value="${k}" ${k === s.status ? 'selected' : ''}>${STATUSES[k]}</option>`)}</select></label>
          <label class="fld"><span>Comment to ${who} (optional)</span><textarea name="body" rows="5" maxlength="3000" placeholder="e.g. Thanks, good idea. We'll try it from next month."></textarea></label>
          <p class="form-msg"></p>
          <button class="btn btn-primary" type="submit">Save and email ${who}</button>
          ${mine ? html`<p class="hint">This is your own suggestion.</p>` : ''}
        </form>`
      : html`<p class="hint">${managers.length > 1 ? `Any manager (${joinNames(managers.map((m) => m.name))})` : managers.length ? managers[0].name : 'The manager'} can comment here and change the status. You are emailed when they do.</p>`;

    const body = html`
      <div class="toolbar">
        ${can(user, 'suggestion_box') && !mine ? html`<a class="btn btn-ghost" href="/admin/suggestion-box">← Suggestion box</a>` : html`<a class="btn btn-ghost" href="/admin/portal/suggestion-box">← My suggestions</a>`}
      </div>
      <div class="sugg-cols">
        <div>
          <div class="info">
            <div><span>From</span>${from}</div>
            <div><span>About</span><b>${CATEGORIES[s.category]}</b></div>
            <div><span>Sent</span><b>${fmtDateTime(s.created_at)}</b></div>
          </div>
          <section class="card">
            <div class="card-h"><h2>${s.title}</h2><span class="right">${boxPill(s.status)}</span></div>
            <p class="pre">${s.body}</p>
          </section>
          <section class="card">
            <h2>Comments</h2>
            ${
              list.length
                ? html`<ol class="box-thread">${list.map(
                    (c) => html`<li><div class="bt-h"><b>${c.author_name}</b> <small class="muted">${fmtDateTime(c.created_at)}</small>${c.status ? html` <span class="muted">moved it to</span> ${boxPill(c.status)}` : ''}</div>
                      ${c.body ? html`<p class="pre">${c.body}</p>` : ''}</li>`,
                  )}</ol>`
                : html`<p class="muted">No comments yet.</p>`
            }
          </section>
        </div>
        <aside>
          <section class="card tracker">
            <div class="card-h"><h2>${can(user, 'suggestion_box') ? 'Reply' : 'Status'}</h2><span class="right">${boxPill(s.status)}</span></div>
            ${commentForm}
          </section>
        </aside>
      </div>`;
    return sendPage(reply, adminPage({ title: `${ref} · ${s.title}`, kicker: can(user, 'suggestion_box') && !mine ? 'Suggestion box' : 'Employee portal', active: can(user, 'suggestion_box') && !mine ? 'manager' : 'portal', user, body }));
  });

  // ------------------------------------------------------------------ API
  app.post('/api/admin/suggestion-box', async (req) => {
    const user = requireStaff(req);
    const input = check(newSuggestionSchema, req.body);
    const s = await createSuggestion(input, user);
    const mail = await emailBox(s, 'new', logError);
    const managers = await listManagers('suggestion_box');
    // An anonymous suggestion is logged as "System" so the audit log doesn't give the sender away.
    await audit(s.anonymous ? null : req, { action: 'suggestion_box.create', summary: `${s.anonymous ? `Anonymous suggestion ${reference(s.number)} was posted` : `${user.name} posted suggestion ${reference(s.number)}`} in the suggestion box. Manager email: ${mail}` });
    return { ok: true, id: s.id, reference: reference(s.number), email: mail, message: emailNote(mail, managersLabel(managers, 'manager')) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/suggestion-box/:id/comment', async (req) => {
    const user = requireStaff(req);
    if (!can(user, 'suggestion_box')) throw new HttpError(403, 'Only the manager can comment on suggestions');
    const s = await getSuggestion(req.params.id);
    if (!s) throw new HttpError(404, 'Suggestion not found');
    const input = check(commentSchema, req.body);
    const { row, changed } = await addComment(s, input, user.name);
    if (!changed) throw new HttpError(400, 'Write a comment or change the status');
    const mail = s.user_id === user.id ? 'own' : await emailBox(row, 'comment', logError, { author: user.name, body: input.body, status: input.status !== s.status ? input.status : null });
    await audit(req, { action: 'suggestion_box.comment', summary: `${user.name} ${input.body ? 'commented on' : 'updated'} suggestion ${reference(s.number)}${input.status !== s.status ? ` (now ${STATUSES[input.status]})` : ''}. Employee email: ${mail}` });
    return { ok: true, email: mail, message: mail === 'own' ? 'Saved.' : emailNote(mail, s.anonymous ? 'the sender' : s.employee_name) };
  });
}
