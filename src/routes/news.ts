import type { FastifyInstance, FastifyReply } from 'fastify';
import { can, requireCard, requireStaff, type SessionUser } from '../auth.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, type Raw } from '../lib/html.js';
import { sendPage, staffPageUser } from '../lib/pages.js';
import { adminPage, icon } from '../views/layout.js';
import { IMAGE_STYLES, cardNews, createNews, deleteNews, fmtPosted, getNews, getNewsImage, imageChange, isNewFor, isThisWeek, listNews, markRead, newsSchema, readIds, updateNews, type ImageStyle, type NewsRow } from '../news/model.js';

// News: the manager posts announcements for all employees from the Manager portal (/admin/news);
// employees read them on the Employee portal card and under All news (/admin/portal/news). No emails.

const notFound = (reply: FastifyReply) => reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/portal">Employee portal</a></p>');

function check(body: unknown) {
  const r = newsSchema.safeParse(body);
  if (!r.success) throw new HttpError(400, r.error.issues[0].message);
  const img = imageChange(body);
  if ('error' in img) throw new HttpError(400, img.error);
  return { input: r.data, img };
}

const imageUrl = (p: NewsRow) => `/admin/portal/news/${p.id}/image?v=${p.image_updated_at ? new Date(p.image_updated_at).getTime() : 0}`;

/** The post's picture: a banner goes above the title, a picture under the text (see where each is called). */
const newsImage = (p: NewsRow, where: ImageStyle) =>
  p.has_image && p.image_style === where
    ? html`<a class="news-img ${where}" href="${imageUrl(p)}" target="_blank" rel="noopener"><img src="${imageUrl(p)}" alt="${p.title}" loading="lazy"></a>`
    : '';

const byline = (p: NewsRow) =>
  html`<span class="news-by">${fmtPosted(p.created_at)} · ${p.posted_by_name || 'Management'}${p.edited_by_name ? html` <span class="muted">(edited)</span>` : ''}</span>`;

/**
 * The "News" dropdown on the Employee portal (closed until tapped, under the small Upcoming birthdays box).
 * "New" shows only on this week's posts this person hasn't seen yet. Opening the dropdown marks the posts shown
 * in it as seen (admin.js posts their ids), so the pills are gone the next time the page loads.
 */
export async function newsCard(user: SessionUser): Promise<Raw> {
  const isManager = can(user, 'news');
  const rows = await listNews(CARD_LOOKUP);
  const { posts, thisWeek } = cardNews(rows);
  const read = await readIds(user.id, rows.map((p) => p.id));
  const fresh = rows.filter((p) => isNewFor(p, read)).length;
  const unseen = posts.filter((p) => isNewFor(p, read)).map((p) => p.id);
  return html`<details class="card news-card pdrop"${unseen.length ? html` data-news-read="${unseen.join(',')}"` : ''}>
    <summary class="card-h pdrop-h"><h2>${icon('news')} News</h2>${fresh ? html`<span class="pill ok">${fresh} new</span>` : ''}${rows.length ? html`<a class="right" href="/admin/portal/news">All news</a>` : html`<span class="right"></span>`}<span class="pdrop-chev" aria-hidden="true"></span></summary>
    <div class="pdrop-b">
    ${
      posts.length
        ? html`${thisWeek ? '' : html`<p class="muted news-none">Nothing new this week. The latest news:</p>`}
          <ul class="news-list">${posts.map(
            (p) => html`<li>
              ${newsImage(p, 'banner')}
              <a class="news-t" href="/admin/portal/news#n-${p.id}"><b>${p.title}</b>${isNewFor(p, read) ? html` <span class="pill ok">New</span>` : ''}</a>
              ${byline(p)}
              <p class="pre news-body">${p.body}</p>
              ${newsImage(p, 'picture')}</li>`,
          )}</ul>`
        : html`<p class="muted">No news yet. Announcements from management show here.</p>`
    }
    ${isManager ? html`<p class="hint"><a href="/admin/news">Post news</a> (Manager portal).</p>` : ''}
    </div>
  </details>`;
}
/** Enough rows to find this week's posts. */
const CARD_LOOKUP = 20;

export default async function newsRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ Employee portal: all news
  app.get('/admin/portal/news', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const rows = await listNews();
    // Opening All news counts as reading every post on it. The "New" pills still show on this visit (worked out
    // before marking) so the person can see what was new; they are gone next time. A developer previewing
    // another role ("View as") changes nothing.
    const read = await readIds(user.id, rows.map((p) => p.id));
    if (!user.viewAs) await markRead(user.id, rows.filter((p) => !read.has(p.id)).map((p) => p.id));
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal">← Employee portal</a>${can(user, 'news') ? html`<a class="btn btn-primary" href="/admin/news">${icon('plus')}Post news</a>` : ''}</div>
      <p class="hint">Announcements from management to everyone at Tally, newest first.</p>
      ${
        rows.length
          ? rows.map(
              (p) => html`<article class="card news-post" id="n-${p.id}">
                ${newsImage(p, 'banner')}
                <div class="card-h"><h2>${p.title}</h2>${isNewFor(p, read) ? html`<span class="right pill ok">New</span>` : ''}</div>
                ${byline(p)}
                <p class="pre">${p.body}</p>
                ${newsImage(p, 'picture')}
              </article>`,
            )
          : html`<section class="card"><p class="muted">No news yet.</p></section>`
      }`;
    return sendPage(reply, adminPage({ title: 'News', kicker: 'Employee portal', active: 'portal', user, body }));
  });

  // The picture of a post: every Tally employee who can read news can see it (service providers can't).
  app.get<{ Params: { id: string } }>('/admin/portal/news/:id/image', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const f = await getNewsImage(req.params.id);
    if (!f) return reply.status(404).send('Not found');
    return reply
      .type(f.image_mime)
      .header('cache-control', 'private, max-age=86400')
      .header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
      .send(f.image);
  });

  // Seen: the Employee portal posts the ids shown in the News dropdown when it is opened.
  app.post('/api/admin/portal/news/read', async (req) => {
    const user = requireStaff(req);
    const ids = (req.body as { ids?: unknown } | null)?.ids;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) throw new HttpError(400, 'ids must be a list');
    return { ok: true, marked: await markRead(user.id, ids as string[]) };
  });

  // ------------------------------------------------------------------ Manager portal: post, edit, delete
  const form = (p: NewsRow | null) => html`
    <form class="card" data-api="${p ? `/api/admin/news/${p.id}` : '/api/admin/news'}" ${p ? html`data-method="PUT"` : ''} data-done="/admin/news" data-ok="${p ? 'News updated' : 'News posted'}">
      <h2>${p ? 'Edit news' : 'Post news'}</h2>
      <p class="hint">Every Tally employee sees it in their Employee portal under News. Service Providers don't. Nobody is emailed.</p>
      <div class="stack-form wide">
        <label class="fld"><span>Title</span><input name="title" required maxlength="150" value="${p?.title ?? ''}" placeholder="e.g. Office closed on 16 December"></label>
        <label class="fld"><span>News</span><textarea name="body" rows="8" maxlength="5000" required placeholder="What everyone should know">${p?.body ?? ''}</textarea></label>
        <div class="fld news-pic" data-current="${p?.has_image ? imageUrl(p) : ''}">
          <span>Picture <small class="muted">(optional, JPG or PNG)</small></span>
          <div class="news-pic-row">
            <div class="news-pic-prev" hidden><img alt="Picture for this news"></div>
            <div class="news-pic-acts">
              <label class="btn btn-ghost news-pic-pick" tabindex="0"><input type="file" accept="image/jpeg,image/png" hidden>${icon('image')}<span>${p?.has_image ? 'Change picture' : 'Add a picture'}</span></label>
              <button type="button" class="btn btn-ghost news-pic-del" hidden>${icon('trash')}Remove picture</button>
            </div>
          </div>
          <div class="news-style" role="radiogroup" aria-label="Show the picture as">
            ${(Object.keys(IMAGE_STYLES) as ImageStyle[]).map(
              (k) => html`<label class="news-style-opt"><input type="radio" name="image_style" value="${k}"${(p?.image_style ?? 'banner') === k ? html` checked` : ''}>
                <span class="news-style-ico ${k}" aria-hidden="true"><i></i><b></b><b></b></span><span>${IMAGE_STYLES[k]}</span></label>`,
            )}
          </div>
          <input type="hidden" name="image" value=""><input type="hidden" name="image_remove" value="">
        </div>
        <p class="form-msg"></p>
        <div class="review-actions">${p ? html`<a class="btn btn-ghost" href="/admin/news">Cancel</a>` : ''}<button class="btn btn-primary" type="submit">${p ? 'Save changes' : 'Post to everyone'}</button></div>
      </div>
    </form>`;

  app.get('/admin/news', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!can(user, 'news')) return reply.redirect('/admin/portal/news');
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
                  ${newsImage(p, 'banner')}<p class="pre news-body">${p.body}</p>${newsImage(p, 'picture')}</li>`,
              )}</ul>`
            : html`<p class="muted">Nothing posted yet.</p>`
        }
      </section>`;
    return sendPage(reply, adminPage({ title: 'News', kicker: 'Manager portal', active: 'manager', user, body, scripts: ['/assets/news.js'] }));
  });

  app.get<{ Params: { id: string } }>('/admin/news/:id/edit', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!can(user, 'news')) return reply.redirect('/admin/portal/news');
    const p = await getNews(req.params.id);
    if (!p) return notFound(reply);
    const body = html`<div class="toolbar"><a class="btn btn-ghost" href="/admin/news">← News</a></div>${form(p)}`;
    return sendPage(reply, adminPage({ title: 'Edit news', kicker: 'Manager portal', active: 'manager', user, body, scripts: ['/assets/news.js'] }));
  });

  // ------------------------------------------------------------------ API (manager only)
  app.post('/api/admin/news', async (req) => {
    const user = requireCard(req, 'news');
    const { input, img } = check(req.body);
    const p = await createNews(input, img, user);
    await audit(req, { action: 'news.create', summary: `${user.name} posted news "${p.title}"${p.has_image ? ` with a ${p.image_style === 'banner' ? 'banner' : 'picture'}` : ''}` });
    return { ok: true, id: p.id };
  });

  app.put<{ Params: { id: string } }>('/api/admin/news/:id', async (req) => {
    const user = requireCard(req, 'news');
    const { input, img } = check(req.body);
    const p = await updateNews(req.params.id, input, img, user);
    if (!p) throw new HttpError(404, 'News not found');
    const pic = img.kind === 'set' ? ' (new picture)' : img.kind === 'remove' ? ' (picture removed)' : '';
    await audit(req, { action: 'news.update', summary: `${user.name} edited news "${p.title}"${pic}` });
    return { ok: true, id: p.id };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/news/:id', async (req) => {
    const user = requireCard(req, 'news');
    const p = await getNews(req.params.id);
    if (!p || !(await deleteNews(p.id))) throw new HttpError(404, 'News not found');
    await audit(req, { action: 'news.delete', summary: `${user.name} deleted news "${p.title}"` });
    return { ok: true };
  });
}
