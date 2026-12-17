import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { can, requireUser, type SessionUser } from '../auth.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { todaySA } from '../leave/model.js';
import {
  KINDS, KIND_ONE, SELECT, STATUSES, STATUS_TONE, canSee, deleteProject, fmtDate, getProject, isoDate, myProjects, projectSchema, reference, saveProject,
  type Kind, type ProjectRow, type ProjectStatus,
} from '../projects/model.js';
import { adminPage, icon, statCard } from '../views/layout.js';
import { sendPage, toLogin } from '../lib/pages.js';

// Projects and small jobs: the manager's list (Manager portal card), add / edit with the person in charge and
// contributors, and the "Projects" tab (/admin/my-projects) where each person sees only what they are on.

function signedIn(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  if (req.user) return req.user;
  void toLogin(req, reply);
  return null;
}

function requireProjectManager(req: FastifyRequest): SessionUser {
  const u = requireUser(req);
  if (!can(u, 'projects')) throw new HttpError(403, 'Only the manager can add or change projects');
  return u;
}

export const statusPill = (s: ProjectStatus) => html`<span class="pill ${STATUS_TONE[s]}">${STATUSES[s]}</span>`;

const overdue = (p: Pick<ProjectRow, 'status' | 'due_date'>) => p.status !== 'completed' && !!p.due_date && isoDate(p.due_date) < todaySA();
const dueText = (p: Pick<ProjectRow, 'status' | 'due_date'>) =>
  p.due_date ? html`<span class="${overdue(p) ? 'bad-text' : ''}">${fmtDate(p.due_date)}${overdue(p) ? ' (overdue)' : ''}</span>` : html`<span class="muted">—</span>`;

const peopleText = (p: ProjectRow) =>
  p.members.length ? html`${p.members.map((m, i) => html`${i ? ', ' : ''}${m.name}${m.technician ? html` <small class="muted">(sub)</small>` : ''}`)}` : html`<span class="muted">—</span>`;

const VIEWS = { open: 'Open', completed: 'Completed', all: 'All' } as const;
type View = keyof typeof VIEWS;

export default async function projectRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ "Projects" tab: only what you are on
  app.get<{ Querystring: { kind?: string } }>('/admin/my-projects', async (req, reply) => {
    const user = signedIn(req, reply);
    if (!user) return;
    const all = await myProjects(user.id);
    // Two sub-tabs: Projects and Small jobs. With no ?kind, open on Projects, unless you are only on small jobs.
    const openOf = (k: Kind) => all.filter((r) => r.kind === k && r.status !== 'completed').length;
    const kind: Kind =
      req.query.kind === 'small_job' || req.query.kind === 'project'
        ? req.query.kind
        : !all.some((r) => r.kind === 'project') && all.some((r) => r.kind === 'small_job') ? 'small_job' : 'project';
    const rows = all.filter((r) => r.kind === kind);
    const what = KINDS[kind].toLowerCase();
    const open = rows.filter((r) => r.status !== 'completed');
    const done = rows.filter((r) => r.status === 'completed');
    const lead = open.filter((r) => r.role === 'lead').length;
    const table = (list: typeof rows, empty: string) =>
      list.length
        ? html`<div class="table-wrap"><table class="grid">
            <thead><tr><th>Ref</th><th>Name</th><th>Client / site</th><th>Your part</th><th>In charge</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>${list.map(
              (p) => html`<tr data-href="/admin/projects/${p.id}" class="${p.status === 'completed' ? 'dim' : ''}">
                <td><a class="ref" href="/admin/projects/${p.id}">${reference(p)}</a></td>
                <td><b>${p.name}</b>${p.job_ref ? html`<small class="job">${p.job_ref}</small>` : ''}</td>
                <td>${p.client || html`<span class="muted">—</span>`}${p.site ? html`<small class="job">${p.site}</small>` : ''}</td>
                <td>${p.role === 'lead' ? html`<span class="pill mgr">In charge</span>` : html`<span class="pill">Contributor</span>`}</td>
                <td>${p.role === 'lead' ? html`<span class="muted">You</span>` : p.lead_name ?? html`<span class="muted">—</span>`}</td>
                <td class="nowrap">${dueText(p)}</td>
                <td>${statusPill(p.status)}</td></tr>`,
            )}</tbody></table></div>`
        : html`<p class="muted">${empty}</p>`;
    const body = html`
      ${can(user, 'projects') && !user.isTechnician ? html`<div class="toolbar"><span class="grow"></span><a class="btn btn-ghost" href="/admin/projects">${icon('projects')}All projects &amp; small jobs</a></div>` : ''}
      <div class="seg kind-seg" aria-label="Projects or small jobs">${(Object.keys(KINDS) as Kind[]).map((k) => html`<a href="?kind=${k}" class="${k === kind ? 'on' : ''}">${KINDS[k]} <i>${openOf(k)}</i></a>`)}</div>
      <p class="hint">Only the ${what} you are on: in charge of, or added to as a contributor. The manager assigns them.</p>
      <div class="stats">
        ${statCard({ value: open.length, label: 'Open', sub: `${what} you are on`, part: open.length, whole: Math.max(rows.length, 1), tone: open.length ? 'green' : 'grey' })}
        ${statCard({ value: lead, label: 'In charge', sub: 'open ones you lead', part: lead, whole: Math.max(open.length, 1), tone: 'grey' })}
        ${statCard({ value: open.filter(overdue).length, label: 'Overdue', sub: 'past the due date', part: open.filter(overdue).length, whole: Math.max(open.length, 1), tone: open.some(overdue) ? 'red' : 'grey' })}
      </div>
      <section class="card my-projects"><div class="card-h"><h2>${icon('projects')} Open</h2><span class="right muted">${open.length}</span></div>
        ${table(open, `You're not on any open ${what} yet.`)}</section>
      ${done.length ? html`<section class="card my-projects"><div class="card-h"><h2>Completed</h2><span class="right muted">${done.length}</span></div>${table(done, '')}</section>` : ''}`;
    return sendPage(reply, adminPage({ title: user.isTechnician ? 'My projects' : 'Projects', active: 'projects', user, body }));
  });

  // ------------------------------------------------------------------ the manager's list
  app.get<{ Querystring: { kind?: string; view?: string; q?: string } }>('/admin/projects', async (req, reply) => {
    const user = signedIn(req, reply);
    if (!user) return;
    if (user.isTechnician || !can(user, 'projects')) return reply.redirect('/admin/my-projects');
    const kind: Kind = req.query.kind === 'small_job' ? 'small_job' : 'project';
    const view: View = (req.query.view ?? '') in VIEWS ? (req.query.view as View) : 'open';
    const q = (req.query.q ?? '').trim().slice(0, 100);
    const params: unknown[] = [kind];
    const where = ['p.kind = $1'];
    if (view === 'open') where.push(`p.status <> 'completed'`);
    if (view === 'completed') where.push(`p.status = 'completed'`);
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
    if (words.length) {
      params.push(words);
      where.push(`lower(concat_ws(' ', p.name, p.job_ref, p.client, p.site, l.name, (SELECT string_agg(u.name, ' ') FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = p.id))) ILIKE ALL ($2::text[])`);
    }
    const rows = (await query<ProjectRow>(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY (p.status = 'completed'), p.due_date NULLS LAST, p.number DESC LIMIT 300`, params)).rows;
    const c = (
      await query<Record<string, number>>(
        `SELECT count(*) FILTER (WHERE kind = 'project' AND status <> 'completed')::int AS project,
                count(*) FILTER (WHERE kind = 'small_job' AND status <> 'completed')::int AS small_job,
                count(*) FILTER (WHERE kind = $1 AND status <> 'completed')::int AS open,
                count(*) FILTER (WHERE kind = $1 AND status = 'completed')::int AS completed,
                count(*) FILTER (WHERE kind = $1)::int AS all,
                count(*) FILTER (WHERE kind = $1 AND status = 'on_hold')::int AS on_hold,
                count(*) FILTER (WHERE kind = $1 AND status <> 'completed' AND due_date < $2::date)::int AS overdue,
                count(*) FILTER (WHERE kind = $1 AND status <> 'completed' AND lead_id IS NULL)::int AS unassigned
           FROM projects`,
        [kind, todaySA()],
      )
    ).rows[0];
    const qs = (o: Record<string, string>) => `?${new URLSearchParams({ kind, view, ...(q ? { q } : {}), ...o })}`;
    const what = KINDS[kind].toLowerCase();
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a><span class="grow"></span>
        <a class="btn btn-primary" href="/admin/projects/new?kind=${kind}">${icon('plus')}New ${KIND_ONE[kind].toLowerCase()}</a></div>
      <div class="seg kind-seg">${(Object.keys(KINDS) as Kind[]).map((k) => html`<a href="?kind=${k}" class="${k === kind ? 'on' : ''}">${KINDS[k]} <i>${c[k]}</i></a>`)}</div>
      <div class="stats">
        ${statCard({ value: c.open, label: 'Open', sub: `${what} not completed`, part: c.open, whole: Math.max(c.all, 1), tone: 'green' })}
        ${statCard({ value: c.on_hold, label: 'On hold', sub: 'waiting on something', part: c.on_hold, whole: Math.max(c.open, 1), tone: c.on_hold ? 'amber' : 'grey' })}
        ${statCard({ value: c.overdue, label: 'Overdue', sub: 'past the due date', part: c.overdue, whole: Math.max(c.open, 1), tone: c.overdue ? 'red' : 'grey' })}
        ${statCard({ value: c.unassigned, label: 'Nobody in charge', sub: 'open, no person in charge', part: c.unassigned, whole: Math.max(c.open, 1), tone: c.unassigned ? 'amber' : 'grey' })}
      </div>
      <div class="tabs">${(Object.keys(VIEWS) as View[]).map((v) => html`<a href="${qs({ view: v })}" class="${v === view ? 'on' : ''}">${VIEWS[v]}<i>${c[v]}</i></a>`)}</div>
      <form class="filters" method="get" action="/admin/projects">
        <input type="hidden" name="kind" value="${kind}"><input type="hidden" name="view" value="${view}">
        <label class="fld grow"><span>Search</span><input name="q" value="${q}" placeholder="Name, TALQ number, client, site, person…"></label>
        <button class="btn btn-dark" type="submit">Search</button>
        ${q ? html`<a class="btn btn-ghost" href="?kind=${kind}&view=${view}">Clear</a>` : ''}
      </form>
      <div class="table-wrap"><table class="grid">
        <thead><tr><th>Ref</th><th>Name</th><th>Client / site</th><th>In charge</th><th>Contributors</th><th>Due</th><th>Status</th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map(
                (p) => html`<tr data-href="/admin/projects/${p.id}/edit" class="${p.status === 'completed' ? 'dim' : ''}">
                  <td><a class="ref" href="/admin/projects/${p.id}/edit">${reference(p)}</a></td>
                  <td><b>${p.name}</b>${p.job_ref ? html`<small class="job">${p.job_ref}</small>` : ''}</td>
                  <td>${p.client || html`<span class="muted">—</span>`}${p.site ? html`<small class="job">${p.site}</small>` : ''}</td>
                  <td>${p.lead_name ? html`<b>${p.lead_name}</b>` : html`<span class="pill warn">Nobody yet</span>`}</td>
                  <td>${peopleText(p)}</td>
                  <td class="nowrap">${dueText(p)}</td>
                  <td>${statusPill(p.status)}</td></tr>`,
              )
            : html`<tr><td colspan="7" class="empty">No ${view === 'all' ? '' : VIEWS[view].toLowerCase() + ' '}${what}${q ? ' match your search' : ' yet'}. <a href="/admin/projects/new?kind=${kind}">Add one</a></td></tr>`
        }</tbody></table></div>`;
    return sendPage(reply, adminPage({ title: 'Projects & small jobs', kicker: 'Manager portal', active: 'manager', user, body }));
  });

  // ------------------------------------------------------------------ add / edit / view one
  async function people() {
    return (await query<{ id: string; name: string; role: string; job_title: string }>(`SELECT id, name, role, job_title FROM users WHERE active ORDER BY (role = 'technician'), name`)).rows;
  }

  function editForm(p: ProjectRow | null, kind: Kind, all: Awaited<ReturnType<typeof people>>) {
    const users = all.filter((u) => u.role !== 'technician');
    const techs = all.filter((u) => u.role === 'technician');
    const isMember = (id: string) => !!p?.members.some((m) => m.id === id);
    const tick = (u: (typeof all)[number]) =>
      html`<label class="pick"><input type="checkbox" name="member_${u.id}" ${isMember(u.id) ? 'checked' : ''}><span><b>${u.name}</b>${u.job_title ? html`<small>${u.job_title}</small>` : ''}</span></label>`;
    return html`<form class="stack-form wide proj-form" data-api="/api/admin/projects${p ? `/${p.id}` : ''}" data-done="${p ? 'reload' : '/admin/projects/{id}/edit'}" data-ok="Saved">
      <div class="proj-cols">
        <section class="card">
          <h2>${icon('projects')} Details</h2>
          <div class="seg kind-pick" role="radiogroup" aria-label="Type">${(Object.keys(KIND_ONE) as Kind[]).map(
            (k) => html`<label><input type="radio" name="kind" value="${k}" ${(p?.kind ?? kind) === k ? 'checked' : ''}>${KIND_ONE[k]}</label>`,
          )}</div>
          <label class="fld"><span>Name</span><input name="name" required maxlength="200" value="${p?.name ?? ''}" placeholder="e.g. Sandton City CCTV upgrade"></label>
          <div class="row2">
            <label class="fld"><span>TALQ / job number</span><input name="job_ref" maxlength="60" value="${p?.job_ref ?? ''}" placeholder="e.g. TALQ8250"></label>
            <label class="fld"><span>Status</span><select name="status">${(Object.keys(STATUSES) as ProjectStatus[]).map((s) => html`<option value="${s}" ${(p?.status ?? 'active') === s ? 'selected' : ''}>${STATUSES[s]}</option>`)}</select></label>
          </div>
          <div class="row2">
            <label class="fld"><span>Client</span><input name="client" maxlength="200" value="${p?.client ?? ''}"></label>
            <label class="fld"><span>Site</span><input name="site" maxlength="300" value="${p?.site ?? ''}" placeholder="Name or address"></label>
          </div>
          <div class="row2">
            <label class="fld"><span>Start date</span><input type="date" name="start_date" value="${isoDate(p?.start_date ?? null)}"></label>
            <label class="fld"><span>Due date</span><input type="date" name="due_date" value="${isoDate(p?.due_date ?? null)}"></label>
          </div>
          <label class="fld"><span>Notes</span><textarea name="notes" rows="4" maxlength="5000" placeholder="Scope, contacts, anything the team should know">${p?.notes ?? ''}</textarea></label>
        </section>
        <section class="card">
          <h2>${icon('users')} People</h2>
          <label class="fld"><span>In charge</span><select name="lead_id"><option value="">Nobody yet</option>${users.map(
            (u) => html`<option value="${u.id}" ${p?.lead_id === u.id ? 'selected' : ''}>${u.name}${u.job_title ? ` – ${u.job_title}` : ''}</option>`,
          )}</select></label>
          <p class="hint">They see it under the Projects tab.</p>
          <h3 class="pick-h">Contributors · Tally Employees</h3>
          <div class="pick-list">${users.map(tick)}</div>
          ${techs.length ? html`<h3 class="pick-h">Service Providers</h3><div class="pick-list">${techs.map(tick)}</div><p class="hint">Service Providers see it under their My projects tab.</p>` : ''}
        </section>
      </div>
      <p class="form-msg"></p>
      <div class="review-actions"><a class="btn btn-ghost" href="/admin/projects?kind=${p?.kind ?? kind}">Cancel</a><button class="btn btn-primary" type="submit">${p ? 'Save changes' : `Add ${KIND_ONE[kind].toLowerCase()}`}</button></div>
    </form>`;
  }

  app.get<{ Querystring: { kind?: string } }>('/admin/projects/new', async (req, reply) => {
    const user = signedIn(req, reply);
    if (!user) return;
    if (user.isTechnician || !can(user, 'projects')) return reply.redirect('/admin/my-projects');
    const kind: Kind = req.query.kind === 'small_job' ? 'small_job' : 'project';
    const body = html`<div class="toolbar"><a class="btn btn-ghost" href="/admin/projects?kind=${kind}">← ${KINDS[kind]}</a></div>${editForm(null, kind, await people())}`;
    return sendPage(reply, adminPage({ title: `New ${KIND_ONE[kind].toLowerCase()}`, kicker: 'Projects & small jobs', active: 'manager', user, body }));
  });

  // Edit details and people: only the manager (and the developer while they have manager rights), from the Manager portal.
  app.get<{ Params: { id: string } }>('/admin/projects/:id/edit', async (req, reply) => {
    const user = signedIn(req, reply);
    if (!user) return;
    if (user.isTechnician || !can(user, 'projects')) return reply.redirect(`/admin/projects/${encodeURIComponent(req.params.id)}`);
    const p = await getProject(req.params.id);
    if (!p) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/projects">Projects &amp; small jobs</a></p>');
    const ref = reference(p);
    const body = html`<div class="toolbar"><a class="btn btn-ghost" href="/admin/projects?kind=${p.kind}">← ${KINDS[p.kind]}</a><span class="grow"></span>
        <a class="btn btn-ghost" href="/admin/projects/${p.id}">Open project page</a>
        <button class="btn btn-danger" data-api="/api/admin/projects/${p.id}" data-method="DELETE" data-confirm="Delete ${ref} ${p.name.replace(/"/g, '')}? This cannot be undone. To keep it on record, set it to Completed instead." data-done="/admin/projects?kind=${p.kind}" data-ok="Deleted">${icon('trash')}Delete</button></div>
      <p class="muted">${ref} · added by ${p.created_by} · ${statusPill(p.status)}</p>
      ${editForm(p, p.kind, await people())}`;
    return sendPage(reply, adminPage({ title: `${ref} · ${p.name}`, kicker: `Manager portal · ${KIND_ONE[p.kind]}`, active: 'manager', user, body }));
  });

  // The project page: what the person in charge and contributors see from the Projects tab. Details and people are
  // read-only here for everyone, the manager too: they are changed only in the Manager portal.
  app.get<{ Params: { id: string } }>('/admin/projects/:id', async (req, reply) => {
    const user = signedIn(req, reply);
    if (!user) return;
    const p = await getProject(req.params.id);
    if (!p || !canSee(user, p)) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/my-projects">Projects</a></p>');
    const ref = reference(p);
    const onIt = p.lead_id === user.id || p.members.some((m) => m.id === user.id);
    const back = html`<a class="btn btn-ghost" href="/admin/my-projects">← ${user.isTechnician ? 'My projects' : 'Projects'}</a>`;
    const body = html`<div class="toolbar">${back}<span class="grow"></span>${can(user, 'projects') && !user.isTechnician ? html`<a class="btn btn-ghost" href="/admin/projects/${p.id}/edit">${icon('edit')}Edit details &amp; people (Manager portal)</a>` : ''}</div>
      <div class="info">
        <div><span>Type</span><b>${KIND_ONE[p.kind]}</b><small>${ref}</small></div>
        <div><span>Status</span>${statusPill(p.status)}</div>
        <div><span>Your part</span><b>${p.lead_id === user.id ? 'In charge' : onIt ? 'Contributor' : 'Manager (not on it)'}</b></div>
        <div><span>TALQ / job number</span><b>${p.job_ref || '—'}</b></div>
        <div><span>Client</span><b>${p.client || '—'}</b></div>
        <div><span>Site</span><b>${p.site || '—'}</b></div>
        <div><span>Start</span><b>${fmtDate(p.start_date) || '—'}</b></div>
        <div><span>Due</span><b class="${overdue(p) ? 'bad-text' : ''}">${fmtDate(p.due_date) || '—'}${overdue(p) ? ' (overdue)' : ''}</b></div>
      </div>
      <section class="card"><h2>People</h2>
        <p><b>In charge:</b> ${p.lead_name ?? html`<span class="muted">nobody yet</span>`}</p>
        <p><b>Contributors:</b> ${peopleText(p)}</p></section>
      ${p.notes ? html`<section class="card"><h2>Notes</h2><p class="pre">${p.notes}</p></section>` : ''}
      <p class="hint">The details and who is on it are set by the manager in the Manager portal. Ask them if something is wrong.</p>`;
    return sendPage(reply, adminPage({ title: `${ref} · ${p.name}`, kicker: user.isTechnician ? 'My projects' : 'Projects', active: 'projects', user, body }));
  });

  // ------------------------------------------------------------------ API (manager only)
  const parse = (body: unknown) => {
    const r = projectSchema.safeParse(body);
    if (!r.success) throw new HttpError(400, r.error.issues[0].message);
    return r.data;
  };

  app.post('/api/admin/projects', async (req) => {
    const user = requireProjectManager(req);
    const input = parse(req.body);
    const r = await saveProject(null, input, user.name);
    if (r.error) throw new HttpError(400, r.error);
    const p = (await getProject(r.id!))!;
    await audit(req, { action: 'project.create', summary: `Added ${KIND_ONE[p.kind].toLowerCase()} ${reference(p)} ${p.name}${p.lead_name ? `, ${p.lead_name} in charge` : ''}` });
    return { ok: true, id: p.id };
  });

  app.post<{ Params: { id: string } }>('/api/admin/projects/:id', async (req) => {
    requireProjectManager(req);
    const before = await getProject(req.params.id);
    if (!before) throw new HttpError(404, 'Project not found');
    const r = await saveProject(before.id, parse(req.body), '');
    if (r.error) throw new HttpError(400, r.error);
    const p = (await getProject(before.id))!;
    const changes = [
      p.status !== before.status ? `status ${STATUSES[p.status]}` : '',
      p.lead_id !== before.lead_id ? `in charge ${p.lead_name ?? 'nobody'}` : '',
      p.members.map((m) => m.id).sort().join() !== before.members.map((m) => m.id).sort().join() ? `contributors ${p.members.map((m) => m.name).join(', ') || 'none'}` : '',
    ].filter(Boolean);
    await audit(req, { action: 'project.edit', summary: `Updated ${reference(p)} ${p.name}${changes.length ? `: ${changes.join('; ')}` : ''}` });
    return { ok: true, id: p.id };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/projects/:id', async (req) => {
    requireProjectManager(req);
    const p = await getProject(req.params.id);
    if (!p || !(await deleteProject(p.id))) throw new HttpError(404, 'Project not found');
    await audit(req, { action: 'project.delete', summary: `Deleted ${KIND_ONE[p.kind].toLowerCase()} ${reference(p)} ${p.name}` });
    return { ok: true };
  });
}
