import type { FastifyInstance } from 'fastify';
import { requireStaff, type SessionUser } from '../../auth.js';
import { one, query } from '../../db.js';
import { HttpError } from '../../lib/errors.js';
import { html, type Raw } from '../../lib/html.js';
import { adminPage, fmtDateTime } from '../../views/layout.js';
import { TASKS_CSS, TASKS_JS } from './assets.js';
import pushRoutes from './push-routes.js';
import { notify } from './push.js';
import {
  ALL_STATUSES, CLOSED, FILE_EXTS, INLINE_MIMES, MAX_FILES_PER_TASK, MAX_FILE_BYTES, PRIORITIES, SORTS, STATUS_TONE, VIEWS, addEntry, assignTask, badgeCount,
  createTask, deadlineLabel, detailsSchema, entries, entrySchema, fileKind, files, invite, isShared, listTasks, listUrl, markRead, members, mustGetTask, newTaskSchema, parse,
  clearReminder, permissions, reference, reminderMoment, reminderSchema, resolutionSchema, setReminder, setStatus, toSaLocal, staff, statusChoices, statusSchema, todaySA, uninvite, userPick, viewCounts, type Entry, type ListRow, type Me,
  type Sort, type Status, type TaskRow, type View,
} from './model.js';
import { sendPage, staffPageUser } from '../../lib/pages.js';

const ASSET_VERSION = '5';
const CSS_LINK = html`<link rel="stylesheet" href="/addons/tasks/tasks.css?v=${ASSET_VERSION}">`;

const me = (u: SessionUser): Me => ({ id: u.id, name: u.name });

/** Office users only. Technicians are sent to their reports; nobody signed in goes to sign in. */
const pill = (s: Status) => html`<span class="pill ${STATUS_TONE[s]}">${ALL_STATUSES[s]}</span>`;
const initial = (name: string | null) => (name ?? '?').trim().charAt(0).toUpperCase() || '?';
const av = (name: string | null, cls = '') => html`<span class="tk-av ${cls}" aria-hidden="true">${initial(name)}</span>`;
const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fmtDay = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
/** "Thu 18 Dec, 08:00" in South African time. */
const fmtShort = (d: Date) =>
  d.toLocaleString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Johannesburg' }).replace(/,(?=[^,]*,)/, '');
const CLOCK = html`<svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M5 3 2 6M19 3l3 3"/></svg>`;
const CHAT = html`<svg class="ico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-5A8 8 0 1 1 21 12z"/></svg>`;
export const BELL = html`<svg class="ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>`;
const LOCK = html`<svg class="ico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;

/** "Only me" / "To Cobus" / "From Henk" / "Invited by Henk". */
function who(t: ListRow | (TaskRow & { my_role: string }), meId: string): { label: string; name: string | null; mine: boolean } {
  if (!isShared(t)) return { label: 'Only me', name: t.owner_name, mine: true };
  if (t.assignee_id === meId) return { label: `From ${t.owner_name}`, name: t.owner_name, mine: false };
  if (t.my_role === 'invited') return { label: `${t.owner_name} → ${t.assignee_name}`, name: t.assignee_name, mine: false };
  return { label: `To ${t.assignee_name}`, name: t.assignee_name, mine: false };
}

function subLine(t: ListRow, meId: string): string {
  const bits: string[] = [];
  if (!isShared(t)) bits.push('Private to-do');
  else if (t.assignee_id === meId) bits.push(`Assigned by ${t.owner_name}`);
  else if (t.my_role === 'invited') bits.push('You were invited');
  else bits.push('Assigned by you');
  if (t.job_ref) bits.push(t.job_ref);
  if (t.unread) bits.push(`${t.unread} new`);
  if (t.remind_at) bits.push(`⏰ ${fmtShort(t.remind_at)}`);
  return bits.join(' · ');
}

function personOptions(people: { id: string; name: string }[], skip: Set<string>, empty = 'Choose a person…'): Raw {
  const list = people.filter((p) => !skip.has(p.id));
  return html`<option value="">${empty}</option>${list.map((p) => html`<option value="${p.id}">${p.name}</option>`)}`;
}

export default async function tasksRoutes(app: FastifyInstance) {
  await pushRoutes(app, staffPageUser, sendPage);
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES }, (_req, body, done) => done(null, body));

  // ------------------------------------------------------------------ assets (kept inside the add-on folder)
  app.get('/addons/tasks/tasks.css', async (_req, reply) => reply.type('text/css; charset=utf-8').header('cache-control', 'no-cache').send(TASKS_CSS));
  app.get('/addons/tasks/tasks.js', async (_req, reply) => reply.type('application/javascript; charset=utf-8').header('cache-control', 'no-cache').send(TASKS_JS));

  // ------------------------------------------------------------------ list
  app.get<{ Querystring: { view?: string; sort?: string; q?: string } }>('/admin/tasks', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const view: View = (req.query.view ?? '') in VIEWS ? (req.query.view as View) : 'open';
    const sort: Sort = (req.query.sort ?? '') in SORTS ? (req.query.sort as Sort) : view === 'reminders' ? 'reminder' : 'updated';
    const q = (req.query.q ?? '').trim().slice(0, 100);
    const today = todaySA();
    const [rows, counts] = await Promise.all([listTasks(user.id, view, sort, q, today), viewCounts(user.id, today)]);
    const link = (v: View) => `/admin/tasks?${new URLSearchParams({ ...(v !== 'open' ? { view: v } : {}), ...(req.query.sort ? { sort } : {}) })}`;
    const body = html`${CSS_LINK}
      <div class="toolbar"><a class="btn btn-primary" href="/admin/tasks/new">+ New task</a>
        <button type="button" class="btn btn-primary" data-quick-toggle aria-controls="tk-quick" aria-expanded="false">+ Quick add</button>
        <a class="btn btn-ghost tk-bell" href="/admin/tasks/notifications" title="Notifications on your phone or computer">${BELL}<span>Notifications</span></a>
        <span class="right muted tk-private-note">${LOCK} Your to-dos are private until you assign them. Nobody else can see them.</span></div>
      <form class="card tk-quick" id="tk-quick" hidden data-api="/api/admin/tasks" data-reset data-done="reload" data-ok="Added to your to-dos">
        <label class="fld grow"><span>Quick add</span><input name="title" data-dictate required maxlength="200" placeholder="Type a to-do and press Enter…" autocomplete="off"></label>
        <div class="tk-quick-actions"><button class="btn btn-primary" type="submit">+ Add</button>
          <button class="btn btn-ghost" type="button" data-quick-close>Cancel</button></div>
        <p class="form-msg"></p>
      </form>
      <nav class="tabs" aria-label="Which tasks">${(Object.keys(VIEWS) as View[]).map((v) => html`<a href="${link(v)}" class="${v === view ? 'on' : ''}">${VIEWS[v]} <i>${counts[v]}</i></a>`)}</nav>
      <form class="filters" method="get" action="/admin/tasks">
        ${view !== 'open' ? html`<input type="hidden" name="view" value="${view}">` : ''}
        <label class="fld grow"><span>Search</span><input name="q" value="${q}" placeholder="Title, TALQ ref, person…"></label>
        <label class="fld"><span>Sort</span><select name="sort" data-autosubmit>${(Object.keys(SORTS) as Sort[]).map((s) => html`<option value="${s}" ${s === sort ? 'selected' : ''}>${SORTS[s]}</option>`)}</select></label>
        <button class="btn btn-ghost" type="submit">Search</button>
      </form>
      <div class="table-wrap tk-list"><table class="grid">
        <thead><tr><th>Ref</th><th>Task</th><th>Who</th><th>Deadline</th><th>Priority</th><th>Status</th><th><span class="sr">Messages</span></th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map((t) => {
                const w = who(t, user.id);
                const dl = deadlineLabel(t.deadline, t.status, today);
                return html`<tr data-href="/admin/tasks/${t.id}" class="${CLOSED.includes(t.status) ? 'dim' : ''} ${t.unread || (t.assignee_id === user.id && t.status === 'new') ? 'tk-unread' : ''}">
                  <td><a class="ref" href="/admin/tasks/${t.id}">${reference(t.number)}</a></td>
                  <td class="tk-title"><b>${t.title}</b><small>${subLine(t, user.id)}</small></td>
                  <td class="nowrap"><span class="tk-who">${w.mine ? html`<span class="tk-av me" aria-hidden="true">${LOCK}</span>` : av(w.name)}${w.label}</span></td>
                  <td class="nowrap tk-dl ${dl.tone}">${dl.text}</td>
                  <td>${t.priority === 'normal' ? html`<span class="muted">Normal</span>` : html`<span class="tk-prio ${t.priority}">${PRIORITIES[t.priority]}</span>`}</td>
                  <td class="nowrap">${pill(t.status)}</td>
                  <td class="nowrap">${t.messages ? html`<span class="tk-chat ${t.unread ? 'new' : ''}" title="${t.messages} message${t.messages === 1 ? '' : 's'}${t.unread ? `, ${t.unread} new` : ''}">${CHAT}${t.messages}</span>` : ''}</td>
                </tr>`;
              })
            : html`<tr><td colspan="7" class="empty">${q ? 'Nothing matches that search.' : view === 'closed' ? 'Nothing completed yet.' : view === 'acknowledged' ? 'No acknowledged tasks.' : view === 'past_due' ? 'Nothing past its deadline.' : view === 'reminders' ? 'No reminders set. Open a task and press Remind me.' : view === 'open' ? 'No open tasks. Add a to-do above.' : 'Nothing here.'}</td></tr>`
        }</tbody></table></div>`;
    return sendPage(reply, adminPage({ title: 'Tasks', kicker: 'My work', active: 'tasks', user, body }));
  });

  // ------------------------------------------------------------------ new task
  app.get('/admin/tasks/new', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const people = await staff();
    const body = html`${CSS_LINK}
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/tasks">← Tasks</a></div>
      <form class="card tk-new" data-api="/api/admin/tasks" data-done="/admin/tasks/{id}" data-ok="Task saved">
        <h2>New task</h2>
        <p class="hint">Only the title is needed. Leave "Assign to" empty to keep it as your own private to-do.</p>
        <div class="stack-form wide">
          <label class="fld"><span>Title</span><input name="title" data-dictate required maxlength="200" autofocus placeholder="What needs doing?"></label>
          <label class="fld"><span>Original instruction <small class="muted">(optional)</small></span><textarea name="instruction" data-dictate rows="4" maxlength="5000" placeholder="What was asked, by whom, any details"></textarea></label>
          <div class="row3">
            <label class="fld"><span>Deadline</span><input type="date" name="deadline"></label>
            <label class="fld"><span>Priority</span><select name="priority">${(Object.keys(PRIORITIES) as (keyof typeof PRIORITIES)[]).map((p) => html`<option value="${p}" ${p === 'normal' ? 'selected' : ''}>${PRIORITIES[p]}</option>`)}</select></label>
            <label class="fld"><span>TALQ / job ref</span><input name="job_ref" maxlength="60" placeholder="e.g. TALQ8384"></label>
          </div>
          <div class="tk-assign-box">
            <label class="fld"><span>Assign to <small class="muted">(optional)</small></span><select name="assign_to">${personOptions(people, new Set([user.id]), 'Nobody (keep it private)')}</select></label>
            <label class="fld"><span>First message to them <small class="muted">(optional)</small></span><textarea name="message" data-dictate rows="2" maxlength="5000"></textarea></label>
          </div>
          <p class="form-msg"></p>
          <div class="review-actions"><a class="btn btn-ghost" href="/admin/tasks">Cancel</a><button class="btn btn-primary" type="submit">Save task</button></div>
        </div>
      </form>`;
    return sendPage(reply, adminPage({ title: 'New task', kicker: 'Tasks', active: 'tasks', user, body }));
  });

  // ------------------------------------------------------------------ task card
  app.get<{ Params: { id: string } }>('/admin/tasks/:id', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const t = await mustGetTask(req.params.id, user.id).catch(() => null);
    if (!t) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/tasks">Tasks</a></p>');
    const [people, timeline, attached, everyone] = await Promise.all([members(t.id), entries(t.id), files(t.id), staff()]);
    await markRead(t.id, user.id);
    const can = permissions(t, user.id);
    const shared = isShared(t);
    const api = `/api/admin/tasks/${t.id}`;
    const updates = timeline.filter((e) => e.kind === 'update').reverse();
    const thread = timeline.filter((e) => e.kind !== 'update');
    const dl = deadlineLabel(t.deadline, t.status);
    const onCard = new Set(people.map((p) => p.user_id));
    const back = listUrl(req.headers.referer);

    const statusBlock = can.changeStatus
      ? html`<div class="tk-status" role="group" aria-label="Status">${statusChoices(t).map(
          (s) => html`<button type="button" class="tk-st ${STATUS_TONE[s]} ${t.status === s ? 'on' : ''}" aria-pressed="${t.status === s}" ${t.status === s ? '' : html`data-api="${api}/status" data-body='${JSON.stringify({ status: s })}' data-done="${back}" data-ok="${reference(t.number)} set to ${ALL_STATUSES[s]}"`}>${t.status === s ? '✓ ' : ''}${ALL_STATUSES[s]}</button>`,
        )}<button type="button" class="tk-st tk-rem ${t.status === 'reminder' ? 'on' : ''}" aria-pressed="${t.status === 'reminder'}" aria-controls="tk-remind-box" data-remind-open title="${t.remind_at ? 'Change or cancel the reminder' : 'Pick a date and time to be reminded'}">${t.status === 'reminder' ? '✓ ' : ''}Reminder set</button></div>
        <p class="hint">${t.status === 'new' ? html`<b>New:</b> waiting for ${t.assignee_name} to acknowledge it. ` : t.status === 'reminder' && t.remind_at ? html`<b>Reminder set</b>${t.remind_by ? ` by ${t.remind_by}` : ''} for ${fmtShort(t.remind_at)}. When it goes off or is cancelled the status goes back to ${ALL_STATUSES[t.status_before_reminder ?? (shared ? 'acknowledged' : 'open')]}. ` : t.status_by ? `Set to ${ALL_STATUSES[t.status]} by ${t.status_by}, ${fmtDateTime(t.status_at)}. ` : ''}${shared ? `Only ${t.owner_name} and ${t.assignee_name} can change the status. Everyone on the task can comment.` : 'Only you can see this to-do.'}</p>`
      : html`<p class="tk-status-ro">${pill(t.status)} <span class="muted">${t.status_by ? `set by ${t.status_by}, ${fmtDateTime(t.status_at)}` : ''} · Only ${t.owner_name} and ${t.assignee_name} can change the status.</span></p>`;

    const details = can.editDetails
      ? html`<form class="tk-details" data-api="${api}" data-method="PUT" data-done="reload" data-ok="Saved">
          <label class="fld"><span>Title</span><input name="title" data-dictate required maxlength="200" value="${t.title}"></label>
          <div class="row3">
            <label class="fld"><span>Deadline</span><input type="date" name="deadline" value="${t.deadline ?? ''}" class="${dl.tone === 'late' ? 'tk-late' : ''}"></label>
            <label class="fld"><span>Priority</span><select name="priority">${(Object.keys(PRIORITIES) as (keyof typeof PRIORITIES)[]).map((p) => html`<option value="${p}" ${p === t.priority ? 'selected' : ''}>${PRIORITIES[p]}</option>`)}</select></label>
            <label class="fld"><span>TALQ / job ref</span><input name="job_ref" maxlength="60" value="${t.job_ref}"></label>
          </div>
          <label class="fld"><span>Original instruction</span><textarea name="instruction" data-dictate rows="4" maxlength="5000" placeholder="What was asked, by whom, any details">${t.instruction}</textarea></label>
          <p class="form-msg"></p>
          <div><button class="btn btn-ghost" type="submit">Save details</button></div>
        </form>`
      : html`<div class="tk-facts">
          <div><span>Deadline</span><b class="tk-dl ${dl.tone}">${dl.text}</b></div>
          <div><span>Priority</span><b>${PRIORITIES[t.priority]}</b></div>
          <div><span>TALQ / job ref</span><b>${t.job_ref || '—'}</b></div>
        </div>
        <h3>Original instruction</h3>
        <div class="tk-instruction">${t.instruction ? html`<p class="pre">${t.instruction}</p>` : html`<p class="muted">None written.</p>`}<small class="muted">From ${t.owner_name}, ${fmtDateTime(t.created_at)}. Only ${t.owner_name} can change it.</small></div>`;

    const updatesBlock = html`<h3>Updates</h3>
      ${updates.length ? html`<ol class="tk-updates">${updates.map((u) => html`<li><span class="muted">${fmtDateTime(u.created_at)}${shared ? ` · ${u.author_name}` : ''}</span><p class="pre">${u.body}</p></li>`)}</ol>` : html`<p class="muted">No updates yet.</p>`}
      ${can.addUpdate ? html`<form class="tk-inline" data-api="${api}/entries" data-reset data-done="reload"><input type="hidden" name="kind" value="update"><label class="fld grow"><span class="sr">Add an update</span><input name="body" data-dictate required maxlength="5000" placeholder="Add a progress update…"></label><button class="btn btn-ghost" type="submit">Add</button><p class="form-msg"></p></form>` : ''}`;

    const filesBlock = html`<h3>Files</h3>
      ${attached.length ? html`<ul class="tk-files">${attached.map((f) => html`<li><a href="/admin/tasks/files/${f.id}" target="_blank" rel="noopener">${f.file_name}</a> <small class="muted">${fmtSize(f.size)} · ${f.added_by}, ${fmtDateTime(f.created_at)}</small>
          ${can.owner || f.added_by_id === user.id ? html`<button class="link danger" data-api="${api}/files/${f.id}" data-method="DELETE" data-confirm="Remove ${f.file_name}?" data-done="reload">Remove</button>` : ''}</li>`)}</ul>` : html`<p class="muted">No files.</p>`}
      ${attached.length < MAX_FILES_PER_TASK
        ? html`<form class="tk-upload tk-inline" data-url="${api}/files" data-max="${MAX_FILE_BYTES}"><label class="fld grow"><span class="sr">File or photo</span><input type="file" name="file" required accept="${FILE_EXTS.map((e) => `.${e}`).join(',')}"></label><button class="btn btn-ghost" type="submit">Upload</button><p class="form-msg"></p></form>
          <p class="hint">PDF, pictures, Office files, up to ${MAX_FILE_BYTES / 1048576} MB each.</p>`
        : ''}`;

    const resolution = can.resolve
      ? html`<form class="tk-resolve" data-api="${api}/resolution" data-method="PUT" data-done="reload" data-ok="Saved">
          <div class="tk-res-grid">
            <label class="fld"><span>How it was resolved</span><textarea name="resolution" data-dictate rows="3" maxlength="5000" placeholder="e.g. Pack emailed to the principal, copy to Henk">${t.resolution}</textarea></label>
            <label class="fld"><span>Resolved on</span><input type="date" name="resolved_on" value="${t.resolved_on ?? ''}"></label>
          </div>
          <p class="form-msg"></p><div><button class="btn btn-ghost" type="submit">Save resolution</button></div>
        </form>`
      : t.resolution || t.resolved_on
        ? html`<p class="pre">${t.resolution || '—'}</p>${t.resolved_on ? html`<small class="muted">Resolved on ${fmtDay(t.resolved_on)}</small>` : ''}`
        : html`<p class="muted">Not resolved yet.</p>`;

    // "Remind me about this task again in" (Jandre, 2026-12-17): anyone on the task can set it. When the time
    // comes, everyone on the task gets a notification and the task gets its red dot again.
    const reminderBlock = html`<div class="tk-remind">
        ${t.remind_at
          ? html`<p class="tk-remind-on">${CLOCK} Reminder set for <b>${fmtShort(t.remind_at)}</b>${t.remind_by ? ` by ${t.remind_by}` : ''}.
              <button type="button" class="link danger" data-api="${api}/reminder" data-method="DELETE" data-done="reload" data-ok="Reminder cancelled">Cancel reminder</button></p>`
          : ''}
        <details class="tk-remind-box ${can.changeStatus ? 'tk-remind-via-status' : ''}" id="tk-remind-box">
          <summary class="btn btn-ghost sm">${CLOCK} ${t.remind_at ? 'Change reminder' : 'Remind me'}</summary>
          <form class="tk-inline" data-api="${api}/reminder" data-method="PUT" data-done="${back}" data-ok="Reminder set">
            <label class="fld grow"><span>Remind me about this task again in</span><input type="datetime-local" name="remind_at" required step="60" value="${t.remind_at ? toSaLocal(t.remind_at) : ''}"></label>
            <button class="btn btn-primary" type="submit">Set reminder</button>
            <p class="form-msg"></p>
          </form>
          <div class="tk-remind-quick" role="group" aria-label="Quick picks">
            <button type="button" class="chip" data-remind-in="60">1 hour</button>
            <button type="button" class="chip" data-remind-in="180">3 hours</button>
            <button type="button" class="chip" data-remind-at="tomorrow">Tomorrow 08:00</button>
            <button type="button" class="chip" data-remind-at="monday">Monday 08:00</button>
            <button type="button" class="chip" data-remind-in="10080">1 week</button>
          </div>
          <p class="hint">${shared ? 'Everyone on this task gets a notification at that time, and the task gets a red dot again.' : 'You get a notification at that time, and the to-do gets a red dot again.'} One reminder per task: a new one replaces the old one.</p>
        </details>
      </div>`;

    const roleLabel = (r: string) => (r === 'owner' ? 'Created it' : r === 'assignee' ? 'Assigned to' : 'Invited');
    const side = shared
      ? html`<section class="card">
          <div class="card-h"><h2>People on this task</h2></div>
          <ul class="tk-people">${people.map((p) => html`<li>${av(p.name, p.role === 'assignee' ? 'red' : p.role === 'owner' ? 'dark' : '')}<span class="grow">${p.name}${p.user_id === user.id ? ' (you)' : ''}</span><small class="muted">${roleLabel(p.role)}</small>
              ${can.owner && p.role === 'invited' ? html`<button class="link danger" data-api="${api}/members/${p.user_id}" data-method="DELETE" data-confirm="Remove ${p.name} from this task?" data-done="reload">Remove</button>` : ''}</li>`)}</ul>
          ${can.invite
            ? html`<form class="tk-inline" data-api="${api}/members" data-done="reload" data-ok="Invited">
                <label class="fld grow"><span>Invite to the discussion</span><select name="user_id" required>${personOptions(everyone, onCard)}</select></label>
                <button class="btn btn-ghost" type="submit">Invite</button><p class="form-msg"></p></form>
              <p class="hint">Invited people can read the task and comment. They can't change the status.</p>
              <details class="tk-reassign"><summary class="link">Reassign to someone else</summary>
                <form class="tk-inline" data-api="${api}/assign" data-done="reload" data-ok="Reassigned">
                  <label class="fld grow"><span>New person</span><select name="user_id" required>${personOptions(everyone, new Set([user.id, t.assignee_id ?? '']))}</select></label>
                  <button class="btn btn-ghost" type="submit">Reassign</button><p class="form-msg"></p></form>
                <p class="hint">${t.assignee_name} stays on the task as an invited person. The status goes back to New.</p>
              </details>`
            : ''}
        </section>
        <section class="card tk-thread" id="discussion">
          <h2>Discussion</h2>
          <ol class="tk-msgs">${thread.map((e) => msg(e, user.id))}</ol>
          ${can.comment
            ? html`<form class="tk-say" data-api="${api}/entries" data-reset data-done="reload"><input type="hidden" name="kind" value="message">
                <label class="fld"><span class="sr">Write a message</span><textarea name="body" data-dictate rows="2" required maxlength="5000" placeholder="Write a message to everyone on this task…"></textarea></label>
                <p class="form-msg"></p><div class="tk-say-go"><button class="btn btn-primary" type="submit">Send</button></div></form>`
            : ''}
        </section>`
      : html`<section class="card tk-assign">
          <h2>Assign to someone</h2>
          <p class="hint">This is your private to-do. Assign it to another office user and the two of you get a discussion thread on this card. You can invite others after that.</p>
          <form class="stack-form wide" data-api="${api}/assign" data-done="reload" data-ok="Assigned">
            <label class="fld"><span>Who should do it?</span><select name="user_id" required>${personOptions(everyone, new Set([user.id]))}</select></label>
            <label class="fld"><span>First message <small class="muted">(optional)</small></span><textarea name="message" data-dictate rows="2" maxlength="5000"></textarea></label>
            <p class="warn-text">They will see this whole task, including your updates, files and the original instruction. You stay the owner.</p>
            <p class="form-msg"></p>
            <div><button class="btn btn-primary" type="submit">Assign</button></div>
          </form>
        </section>`;

    const body = html`${CSS_LINK}
      <div class="toolbar"><a class="btn btn-ghost" href="${back}">← Tasks</a>
        ${can.remove ? html`<button class="btn btn-danger right" data-api="${api}" data-method="DELETE" data-confirm="Delete ${reference(t.number)} for everyone on it? Its messages and files go too. This cannot be undone." data-done="/admin/tasks" data-ok="Task deleted">Delete task</button>` : ''}</div>
      <div class="tk-cols">
        <section class="card tk-main">
          <p class="tk-meta"><b>${reference(t.number)}</b> · ${shared ? html`Created by <b>${t.owner_name}</b>, ${fmtDateTime(t.created_at)} · Assigned to <b>${t.assignee_name}</b>` : html`${LOCK} Private to-do · created ${fmtDateTime(t.created_at)}`}</p>
          <h2 class="tk-h">${t.title}</h2>
          ${can.changeStatus ? '' : reminderBlock}
          ${shared ? html`<a class="btn btn-ghost sm tk-jump" href="#discussion">Go to discussion (${thread.filter((e) => e.kind === 'message').length} messages)</a>` : ''}
          ${statusBlock}
          ${can.changeStatus ? reminderBlock : ''}
          ${details}
          ${updatesBlock}
          ${filesBlock}
          <h3>Resolution</h3>
          ${resolution}
        </section>
        <aside class="tk-side">${side}</aside>
      </div>`;
    return sendPage(reply, adminPage({ title: reference(t.number), kicker: 'Tasks', active: 'tasks', user, body}));
  });

  function msg(e: Entry, meId: string): Raw {
    if (e.kind === 'event') return html`<li class="tk-ev">${e.body} · ${fmtDateTime(e.created_at)}</li>`;
    const mine = e.author_id === meId;
    return html`<li class="tk-m ${mine ? 'mine' : ''}"><small><b>${e.author_name}</b> · ${fmtDateTime(e.created_at)}</small><p class="pre">${e.body}</p></li>`;
  }

  // ------------------------------------------------------------------ files
  app.get<{ Params: { fid: string } }>('/admin/tasks/files/:fid', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const f = /^[0-9a-f-]{36}$/i.test(req.params.fid)
      ? await one<{ file_name: string; mime: string; bytes: Buffer }>(
          `SELECT f.file_name, f.mime, f.bytes FROM tasks_files f JOIN tasks_members m ON m.task_id = f.task_id AND m.user_id = $2 WHERE f.id = $1`,
          [req.params.fid, user.id],
        )
      : null;
    if (!f) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1>');
    const disp = INLINE_MIMES.has(f.mime) ? 'inline' : 'attachment';
    return reply
      .type(f.mime)
      .header('cache-control', 'private, no-store')
      .header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
      .header('content-disposition', `${disp}; filename="${f.file_name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(f.file_name)}`)
      .send(f.bytes);
  });

  // ------------------------------------------------------------------ API
  app.get('/api/admin/tasks/badge', async (req) => {
    const user = requireStaff(req);
    return { count: await badgeCount(user.id) };
  });

  app.post('/api/admin/tasks', async (req, reply) => {
    const user = requireStaff(req);
    const input = parse(newTaskSchema, req.body);
    const id = await createTask(me(user), input);
    if (input.assign_to) notify('assigned', id, [input.assign_to], user);
    return reply.status(201).send({ ok: true, id });
  });

  app.put<{ Params: { id: string } }>('/api/admin/tasks/:id', async (req) => {
    const user = requireStaff(req);
    const t = await mustGetTask(req.params.id, user.id);
    if (!permissions(t, user.id).editDetails) throw new HttpError(403, 'Only the person who created the task can change its details');
    const d = parse(detailsSchema, req.body);
    await query(`UPDATE tasks_tasks SET title = $2, instruction = $3, deadline = $4, priority = $5, job_ref = $6, updated_at = now() WHERE id = $1`, [
      t.id, d.title, d.instruction, d.deadline, d.priority, d.job_ref,
    ]);
    if (isShared(t) && (t.deadline ?? null) !== d.deadline) {
      await addEntry(t.id, me(user), 'event', d.deadline ? `${user.name} set the deadline to ${fmtDay(d.deadline)}` : `${user.name} removed the deadline`);
    }
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/tasks/:id', async (req) => {
    const user = requireStaff(req);
    const t = await mustGetTask(req.params.id, user.id);
    if (!permissions(t, user.id).remove) throw new HttpError(403, 'Only the person who created the task can delete it');
    await query('DELETE FROM tasks_tasks WHERE id = $1', [t.id]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/tasks/:id/status', async (req) => {
    const user = requireStaff(req);
    const changed = await setStatus(req.params.id, me(user), parse(statusSchema, req.body).status);
    if (changed) notify('status', changed.id, [changed.owner_id], user, { status: changed.status });
    return { ok: true };
  });

  app.put<{ Params: { id: string } }>('/api/admin/tasks/:id/resolution', async (req) => {
    const user = requireStaff(req);
    const t = await mustGetTask(req.params.id, user.id);
    if (!permissions(t, user.id).resolve) throw new HttpError(403, 'Only the creator and the person it is assigned to can fill in the resolution');
    const r = parse(resolutionSchema, req.body);
    await query('UPDATE tasks_tasks SET resolution = $2, resolved_on = $3, updated_at = now() WHERE id = $1', [t.id, r.resolution, r.resolved_on]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/tasks/:id/entries', async (req, reply) => {
    const user = requireStaff(req);
    const t = await mustGetTask(req.params.id, user.id);
    const e = parse(entrySchema, req.body);
    const can = permissions(t, user.id);
    if (e.kind === 'update' && !can.addUpdate) throw new HttpError(403, 'Only the creator and the person it is assigned to can add updates. You can write in the discussion.');
    if (e.kind === 'message' && !can.comment) throw new HttpError(400, 'Assign the task first, then you can discuss it');
    await addEntry(t.id, me(user), e.kind, e.body);
    if (e.kind === 'message') notify('comment', t.id, (await members(t.id)).map((m) => m.user_id), user, { preview: e.body });
    return reply.status(201).send({ ok: true });
  });

  app.post<{ Params: { id: string } }>('/api/admin/tasks/:id/assign', async (req) => {
    const user = requireStaff(req);
    const p = parse(userPick, req.body);
    const reassigned = await assignTask(req.params.id, me(user), p.user_id, p.message);
    notify('assigned', req.params.id, [p.user_id], user, { reassigned });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/tasks/:id/members', async (req) => {
    const user = requireStaff(req);
    const pick = parse(userPick, req.body).user_id;
    const name = await invite(req.params.id, me(user), pick);
    notify('invited', req.params.id, [pick], user);
    return { ok: true, name };
  });

  app.put<{ Params: { id: string } }>('/api/admin/tasks/:id/reminder', async (req) => {
    const user = requireStaff(req);
    const at = reminderMoment(parse(reminderSchema, req.body).remind_at);
    await setReminder(req.params.id, me(user), at);
    return { ok: true, remind_at: at.toISOString() };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/tasks/:id/reminder', async (req) => {
    const user = requireStaff(req);
    await clearReminder(req.params.id, me(user));
    return { ok: true };
  });

  app.delete<{ Params: { id: string; uid: string } }>('/api/admin/tasks/:id/members/:uid', async (req) => {
    const user = requireStaff(req);
    await uninvite(req.params.id, me(user), req.params.uid);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Querystring: { name?: string } }>('/api/admin/tasks/:id/files', async (req, reply) => {
    const user = requireStaff(req);
    const t = await mustGetTask(req.params.id, user.id);
    const bytes = req.body;
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'Choose a file to upload');
    const kind = fileKind(req.query.name);
    if (!kind) throw new HttpError(400, `That type of file can't be attached. Allowed: ${FILE_EXTS.join(', ')}`);
    const n = await one<{ n: number }>('SELECT count(*)::int AS n FROM tasks_files WHERE task_id = $1', [t.id]);
    if ((n?.n ?? 0) >= MAX_FILES_PER_TASK) throw new HttpError(400, `A task can have up to ${MAX_FILES_PER_TASK} files`);
    const r = await one<{ id: string }>(
      'INSERT INTO tasks_files (task_id, file_name, mime, size, bytes, added_by_id, added_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [t.id, kind.name, kind.mime, bytes.length, bytes, user.id, user.name],
    );
    if (isShared(t)) await addEntry(t.id, me(user), 'event', `${user.name} added ${kind.name}`);
    else await query('UPDATE tasks_tasks SET updated_at = now() WHERE id = $1', [t.id]);
    return reply.status(201).send({ ok: true, id: r!.id });
  });

  app.delete<{ Params: { id: string; fid: string } }>('/api/admin/tasks/:id/files/:fid', async (req) => {
    const user = requireStaff(req);
    const t = await mustGetTask(req.params.id, user.id);
    const f = /^[0-9a-f-]{36}$/i.test(req.params.fid) ? await one<{ added_by_id: string | null }>('SELECT added_by_id FROM tasks_files WHERE id = $1 AND task_id = $2', [req.params.fid, t.id]) : null;
    if (!f) throw new HttpError(404, 'File not found');
    if (!permissions(t, user.id).owner && f.added_by_id !== user.id) throw new HttpError(403, 'Only the person who added a file, or the task’s creator, can remove it');
    await query('DELETE FROM tasks_files WHERE id = $1', [req.params.fid]);
    await query('UPDATE tasks_tasks SET updated_at = now() WHERE id = $1', [t.id]);
    return { ok: true };
  });
}
