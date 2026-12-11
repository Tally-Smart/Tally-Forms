import type { FastifyInstance, FastifyReply } from 'fastify';
import { requireStaff } from '../auth.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, type Raw } from '../lib/html.js';
import { sendPage, staffPageUser } from '../lib/pages.js';
import { adminPage, icon } from '../views/layout.js';
import { cardNews, createNews, deleteNews, fmtPosted, getNews, isThisWeek, listNews, newsSchema, updateNews, type NewsRow } from '../news/model.js';

// News of the week: the manager posts announcements for all employees from the Manager portal (/admin/news);
// employees read them on the Employee portal card and under All news (/admin/portal/news). No emails.

const notFound = (reply: FastifyReply) => reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/portal">Employee portal</a></p>');

function check(body: unknown) {
  const r = newsSchema.safeParse(body);
  if (!r.success) throw new HttpError(400, r.error.issues[0].message);
  return r.data;
}

const byline = (p: NewsRow) =>
  html`<span class="news-by">${fmtPosted(p.created_at)} · ${p.posted_by_name || 'Management'}${p.edited_by_name ? html` <span class="muted">(edited)</span>` : ''}</span>`;

/** The "News of the week" card on the Employee portal (beside Upcoming birthdays). */
export async function newsCard(isManager: boolean): Promise<Raw> {
  const rows = await listNews(CARD_LOOKUP);
  const { posts, thisWeek } = cardNews(rows);
  return html`<section class="card news-card">
    <div class="card-h"><h2>${icon('news')} News of the week</h2>${rows.length ? html`<a class="right" href="/admin/portal/news">All news</a>` : ''}</div>
    ${
      posts.length
        ? html`${thisWeek ? '' : html`<p class="muted news-none">Nothing new this week. The latest news:</p>`}
          <ul class="news-list">${posts.map(
            (p) => html`<li>
              <a class="news-t" href="/admin/portal/news#n-${p.id}"><b>${p.title}</b>${isThisWeek(p) ? html` <span class="pill ok">New</span>` : ''}</a>
              ${byline(p)}
              <p class="pre news-body">${p.body}</p></li>`,
          )}</ul>`
        : html`<p class="muted">No news yet. Announcements from management show here.</p>`
    }
    ${isManager ? html`<p class="hint"><a href="/admin/news">Post news</a> (Manager portal).</p>` : ''}
  </section>`;
}
/** Enough rows to find this week's posts. */
const CARD_LOOKUP = 20;

export default async function newsRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ Employee portal: all news
  app.get('/admin/portal/news', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const rows = await listNews();
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal">← Employee portal</a>${user.isManager ? html`<a class="btn btn-primary" href="/admin/news">${icon('plus')}Post news</a>` : ''}</div>
      <p class="hint">Announcements from management to everyone at Tally, newest first.</p>
      ${
        rows.length
          ? rows.map(
              (p) => html`<article class="card news-post" id="n-${p.id}">
                <div class="card-h"><h2>${p.title}</h2>${isThisWeek(p) ? html`<span class="right pill ok">New</span>` : ''}</div>
                ${byline(p)}
                <p class="pre">${p.body}</p>
              </article>`,
            )
          : html`<section class="card"><p class="muted">No news yet.</p></section>`
      }`;
    return sendPage(reply, adminPage({ title: 'News of the week', kicker: 'Employee portal', active: 'portal', user, body }));
  });

  // ------------------------------------------------------------------ Manager portal: post, edit, delete
  const form = (p: NewsRow | null) => html`
    <form class="card" data-api="${p ? `/api/admin/news/${p.id}` : '/api/admin/news'}" ${p ? html`data-method="PUT"` : ''} data-done="/admin/news" data-ok="${p ? 'News updated' : 'News posted'}">
      <h2>${p ? 'Edit news' : 'Post news'}</h2>
      <p class="hint">Every Tally employee sees it in their Employee portal under News of the week. Subcontractors don't. Nobody is emailed.</p>
      <div class="stack-form wide">
        <label class="fld"><span>Title</span><input name="title" required maxlength="150" value="${p?.title ?? ''}" placeholder="e.g. Office closed on 16 December"></label>
        <label class="fld"><span>News</span><textarea name="body" rows="8" maxlength="5000" required placeholder="What everyone should know">${p?.body ?? ''}</textarea></label>
        <p class="form-msg"></p>
        <div class="review-actions">${p ? html`<a class="btn btn-ghost" href="/admin/news">Cancel</a>` : ''}<button class="btn btn-primary" type="submit">${p ? 'Save changes' : 'Post to everyone'}</button></div>
      </div>
    </form>`;

  app.get('/admin/news', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!user.isManager) return reply.redirect('/admin/portal/news');
    const rows = await listNews();
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a><a class="btn btn-ghost" href="/admin/portal/news">See it as employees do</a></div>
      ${form(null)}
      <section class="card">
        <div class="card-h"><h2>Posted news</h2><span class="right muted">${rows.length} post${rows.length === 1 ? '' : 's'}</span></div>
        ${
          rows.length
            ? html`<ul class="news-list mgr">${rows.map(
                (p) => html`<li>
                  <div class="news-row"><span><b>${p.title}</b>${isThisWeek(p) ? html` <span class="pill ok">This week</span>` : ''}<br>${byline(p)}</span>
                    <span class="news-acts"><a class="btn btn-ghost" href="/admin/news/${p.id}/edit">${icon('edit')}Edit</a>
                    <button class="btn btn-ghost" data-api="/api/admin/news/${p.id}" data-method="DELETE" data-confirm="Delete “${p.title}”? Employees will no longer see it." data-done="reload" data-ok="Deleted">${icon('trash')}Delete</button></span></div>
                  <p class="pre news-body">${p.body}</p></li>`,
              )}</ul>`
            : html`<p class="muted">Nothing posted yet.</p>`
        }
      </section>`;
    return sendPage(reply, adminPage({ title: 'News of the week', kicker: 'Manager portal', active: 'manager', user, body }));
  });

  app.get<{ Params: { id: string } }>('/admin/news/:id/edit', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!user.isManager) return reply.redirect('/admin/portal/news');
    const p = await getNews(req.params.id);
    if (!p) return notFound(reply);
    const body = html`<div class="toolbar"><a class="btn btn-ghost" href="/admin/news">← News of the week</a></div>${form(p)}`;
    return sendPage(reply, adminPage({ title: 'Edit news', kicker: 'Manager portal', active: 'manager', user, body }));
  });

  // ------------------------------------------------------------------ API (manager only)
  const requireManager = (req: Parameters<typeof requireStaff>[0]) => {
    const user = requireStaff(req);
    if (!user.isManager) throw new HttpError(403, 'Only the manager can post news');
    return user;
  };

  app.post('/api/admin/news', async (req) => {
    const user = requireManager(req);
    const p = await createNews(check(req.body), user);
    await audit(req, { action: 'news.create', summary: `${user.name} posted news "${p.title}"` });
    return { ok: true, id: p.id };
  });

  app.put<{ Params: { id: string } }>('/api/admin/news/:id', async (req) => {
    const user = requireManager(req);
    const p = await updateNews(req.params.id, check(req.body), user);
    if (!p) throw new HttpError(404, 'News not found');
    await audit(req, { action: 'news.update', summary: `${user.name} edited news "${p.title}"` });
    return { ok: true, id: p.id };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/news/:id', async (req) => {
    const user = requireManager(req);
    const p = await getNews(req.params.id);
    if (!p || !(await deleteNews(p.id))) throw new HttpError(404, 'News not found');
    await audit(req, { action: 'news.delete', summary: `${user.name} deleted news "${p.title}"` });
    return { ok: true };
  });
}
