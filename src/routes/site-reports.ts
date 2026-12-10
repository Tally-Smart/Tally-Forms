import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireStaff, requireUser, type SessionUser } from '../auth.js';
import { config } from '../config.js';
import { one } from '../db.js';
import { siteReport } from '../forms/site-report.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, jsonForScript, raw } from '../lib/html.js';
import { ensurePdf, getSubmission, pdfFileName, refreshExcel, type SubmissionRow } from '../lib/submissions.js';
import { imageInfo } from '../site-report/image.js';
import {
  MAX_DRAWINGS, MAX_FILE_BYTES, MAX_PHOTOS, ReportError, addFile, cleanDetails, createReport, deleteFile, finaliseReport,
  cleanStamp, getFile, listFiles, listOwnReports, saveReport, submitForReview,
} from '../site-report/model.js';
import { adminPage, fmtDateTime, icon } from '../views/layout.js';

// Site Report. Only in the backend: you must be signed in (v0.1.17; before that it was a public link).
// Technician: /admin/site-reports lists the reports they started. They add drawings and photos, save
//   as they go (and carry on another day), then press Submit: the report goes to the project managers
//   as a first draft. They can keep changing it until a project manager makes the final submit, and
//   then open its PDF. They never see anyone else's reports.
// Project manager (normal user): can start a report too, and opens any report at
//   /admin/site-reports/<id>. They correct anything and make the Final submit: reference, PDF, Excel.
//   Then Email now on the submission page, as for the other forms.

type Mode = 'tech' | 'pm';
const modeOf = (u: SessionUser): Mode => (u.isTechnician ? 'tech' : 'pm');

/** Per-user limit on uploads per hour. */
function limiter(perHour: number) {
  const hits = new Map<string, number[]>();
  setInterval(() => {
    const now = Date.now();
    for (const [k, list] of hits) if (!list.some((t) => now - t < 3600_000)) hits.delete(k);
  }, 600_000).unref();
  return (key: string) => {
    const now = Date.now();
    const list = (hits.get(key) ?? []).filter((t) => now - t < 3600_000);
    const ok = list.length < perHour;
    if (ok) list.push(now);
    hits.set(key, list);
    return ok;
  };
}

/** Anyone who can open the report can change it until the final submit (Jandre, 2026-12-10). */
function canEdit(sub: SubmissionRow): boolean {
  return sub.status === 'draft' || sub.status === 'review';
}

function editable(sub: SubmissionRow) {
  if (canEdit(sub)) return;
  throw new HttpError(409, `This report had its final submit as ${sub.reference} and can no longer be changed.`);
}

/** The report, if this user may open it: technicians only their own, normal users any. */
async function findReport(user: SessionUser, id: string): Promise<SubmissionRow | null> {
  const sub = await getSubmission(id);
  if (!sub || sub.form_slug !== siteReport.slug) return null;
  if (user.isTechnician && sub.owner_id !== user.id) return null;
  return sub;
}

async function state(sub: SubmissionRow) {
  const files = await listFiles(sub.id);
  return {
    reference: sub.reference,
    status: sub.status,
    editable: canEdit(sub),
    created_at: sub.created_at,
    finalised_at: sub.finalised_at,
    details: {
      site_name: sub.data.site_name ?? '',
      client: sub.data.client ?? '',
      technician_name: sub.data.technician_name ?? '',
      report_date: sub.data.report_date ?? '',
    },
    drawings: files.filter((f) => f.kind === 'drawing').map((f) => ({ id: f.id, name: f.name, width: f.width, height: f.height })),
    photos: files
      .filter((f) => f.kind === 'photo')
      .map((f) => ({
        id: f.id, width: f.width, height: f.height, description: f.description,
        stamp: { taken_at: f.taken_at, taken_source: f.taken_source, lat: f.lat, lng: f.lng, accuracy: f.geo_accuracy, geo_source: f.geo_source },
        pin: f.pin_drawing && f.pin_x !== null && f.pin_y !== null ? { drawing: f.pin_drawing, x: f.pin_x, y: f.pin_y } : null,
      })),
    limits: { drawings: MAX_DRAWINGS, photos: MAX_PHOTOS, bytes: MAX_FILE_BYTES },
  };
}

async function editorPage(cfg: Record<string, unknown>): Promise<string> {
  const page = await fs.readFile(path.join(config.publicDir, 'forms', siteReport.page), 'utf8');
  return page.replace('<!--FORM_CONFIG-->', raw(`<script>window.TALLY_FORM=${jsonForScript(cfg)};</script>`).value);
}

const STATUS: Record<string, [string, string]> = {
  draft: ['wait', 'In progress'],
  review: ['warn', 'Submitted · awaiting PM'],
  final: ['ok', 'Final'],
};

export default async function siteReportRoutes(app: FastifyInstance) {
  const allowUpload = limiter(600);

  // pdf.js turns PDF drawings into pictures in the browser. Served from the installed package.
  const pdfjs = path.join(path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'legacy', 'build');
  await app.register(fastifyStatic, { root: pdfjs, prefix: '/assets/vendor/pdfjs/', decorateReply: false, maxAge: 86_400_000, allowedPath: (p) => /^\/pdf(\.worker)?\.min\.mjs$/.test(p) });

  // Pictures arrive as the raw request body.
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES }, (_req, body, done) => done(null, body));

  const toLogin = (req: FastifyRequest, reply: FastifyReply) =>
    reply.redirect(`/admin/login?next=${encodeURIComponent(req.url)}${req.sessionIdleExpired ? '&idle=1' : ''}`);
  const sendPage = (reply: FastifyReply, out: string) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(out);

  // ------------------------------------------------------------------ old public links
  // The form used to be public. Old links (and the "Choose a form" card) now lead to the sign-in.
  app.get(`/f/${siteReport.slug}`, async (_req, reply) => reply.redirect('/admin/site-reports/new'));
  app.get(`/f/${siteReport.slug}/:token`, async (_req, reply) => reply.redirect('/admin/site-reports'));

  // ------------------------------------------------------------------ pages
  // Technician: their own reports. Project managers find site reports under Submissions.
  app.get('/admin/site-reports', async (req, reply) => {
    if (!req.user) return toLogin(req, reply);
    const user = req.user;
    if (!user.isTechnician) return reply.redirect(`/admin/submissions?form=${siteReport.slug}`);
    const rows = await listOwnReports(user.id);
    const open = rows.filter((r) => r.status !== 'final').length;
    const body = html`
      <div class="toolbar">
        <p class="muted">${rows.length ? `${rows.length} report${rows.length === 1 ? '' : 's'}, ${open} still open` : 'You have not started a site report yet.'}</p>
        <span class="grow"></span>
        <a class="btn btn-primary" href="/admin/site-reports/new">${icon('plus')}New site report</a>
      </div>
      <p class="hint">Reports save as you go, so you can carry on another day. Press <b>Submit</b> when you are done: the project manager checks it and makes the final submit, which makes the PDF. Until then you can still make changes.</p>
      <div class="table-wrap"><table class="grid sr-list">
        <thead><tr><th>Site</th><th>Client</th><th>Report date</th><th>Photos</th><th>Reference</th><th>Status</th><th></th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map((r) => {
                const [cls, label] = STATUS[r.status] ?? ['warn', r.status];
                return html`<tr data-href="/admin/site-reports/${r.id}">
                  <td><b>${String(r.data.site_name ?? '') || '—'}</b><span class="muted">Started ${fmtDateTime(r.created_at)}</span></td>
                  <td>${String(r.data.client ?? '') || '—'}</td>
                  <td class="nowrap">${String(r.data.report_date ?? '') || '—'}</td>
                  <td>${String(r.data.photo_count ?? 0)}</td>
                  <td class="ref nowrap">${r.reference}</td>
                  <td><span class="pill ${cls}">${label}</span></td>
                  <td class="nowrap"><a href="/admin/site-reports/${r.id}">${r.status === 'final' ? 'Open PDF' : 'Continue'}</a></td></tr>`;
              })
            : html`<tr><td colspan="7" class="empty">No site reports yet. Press <b>New site report</b> to start one.</td></tr>`
        }</tbody></table></div>`;
    return sendPage(reply, adminPage({ title: 'My site reports', active: 'site-reports', user, body }));
  });

  // Start a report (technician or project manager).
  app.get('/admin/site-reports/new', async (req, reply) => {
    if (!req.user) return toLogin(req, reply);
    const u = req.user;
    const back = u.isTechnician ? '/admin/site-reports' : `/admin/submissions?form=${siteReport.slug}`;
    return sendPage(reply, await editorPage({ slug: siteReport.slug, title: siteReport.title, mode: modeOf(u), id: null, user: u.name, email: u.email, technician: u.isTechnician ? u.name : '', back }));
  });

  app.get<{ Params: { id: string } }>('/admin/site-reports/:id', async (req, reply) => {
    if (!req.user) return toLogin(req, reply);
    const u = req.user;
    const sub = await findReport(u, req.params.id);
    if (!sub) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin">Back to Tally Portal</a></p>');
    if (!u.isTechnician && sub.status === 'final') return reply.redirect(`/admin/submissions/${sub.id}`);
    const back = u.isTechnician ? '/admin/site-reports' : `/admin/submissions/${sub.id}`;
    return sendPage(reply, await editorPage({ slug: siteReport.slug, title: siteReport.title, mode: modeOf(u), id: sub.id, user: u.name, email: u.email, back }));
  });

  // ------------------------------------------------------------------ start
  app.post('/api/admin/site-reports', async (req, reply) => {
    const u = requireUser(req);
    const body = (req.body ?? {}) as { details?: unknown };
    const { data, errors } = cleanDetails(body.details, true);
    if (errors.length) throw new HttpError(400, 'Please check the site details', errors);
    const r = await createReport(data, { ownerId: u.id, ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });
    req.log.info({ reference: r.reference, by: u.name }, 'Site report started');
    return reply.status(201).send({ id: r.id, reference: r.reference });
  });

  // ------------------------------------------------------------------ editing
  type Req<P = object> = FastifyRequest<{ Params: { key: string } & P; Querystring: { kind?: string; name?: string; download?: string } & Record<string, string | undefined> }>;
  const base = '/api/admin/site-reports/:key';
  const find = async (req: FastifyRequest<{ Params: { key: string } }>) => {
    const sub = await findReport(requireUser(req), req.params.key);
    if (!sub) throw new HttpError(404, 'Report not found');
    return sub;
  };

  app.get(base, async (req: Req, reply: FastifyReply) => {
    const sub = await find(req);
    return reply.header('cache-control', 'no-store').send(await state(sub));
  });

  app.put(base, async (req: Req) => {
    const sub = await find(req);
    editable(sub);
    const { errors } = await saveReport(sub, req.body);
    if (errors.length) throw new HttpError(400, 'Please check the site details', errors);
    return { ok: true, saved_at: new Date().toISOString() };
  });

  app.post(`${base}/files`, async (req: Req, reply: FastifyReply) => {
    const sub = await find(req);
    editable(sub);
    if (!allowUpload(requireUser(req).id)) throw new HttpError(429, 'Too many uploads in the last hour. Please try again later.');
    const kind = req.query.kind === 'drawing' ? 'drawing' : req.query.kind === 'photo' ? 'photo' : null;
    if (!kind) throw new HttpError(400, 'Say whether this is a drawing or a photo');
    const bytes = req.body;
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'Send the picture as a JPEG, PNG or WebP image');
    const info = imageInfo(bytes);
    if (!info) throw new HttpError(400, 'That file is not a picture this form can use (JPEG, PNG or WebP).');
    try {
      const f = await addFile(sub, kind, info, bytes, String(req.query.name ?? ''), cleanStamp(req.query));
      return reply.status(201).send({
        id: f.id, width: f.width, height: f.height, name: f.name,
        stamp: { taken_at: f.taken_at, taken_source: f.taken_source, lat: f.lat, lng: f.lng, accuracy: f.geo_accuracy, geo_source: f.geo_source },
      });
    } catch (e) {
      if (e instanceof ReportError) throw new HttpError(400, e.message);
      throw e;
    }
  });

  app.get(`${base}/files/:fid`, async (req: Req<{ fid: string }>, reply: FastifyReply) => {
    const sub = await find(req);
    const f = await getFile(sub.id, req.params.fid);
    if (!f) throw new HttpError(404, 'Picture not found');
    // A file never changes once uploaded, so the browser can keep it.
    return reply.type(f.mime).header('cache-control', 'private, max-age=604800, immutable').send(f.bytes);
  });

  app.delete(`${base}/files/:fid`, async (req: Req<{ fid: string }>) => {
    const sub = await find(req);
    editable(sub);
    await deleteFile(sub, req.params.fid);
    return { ok: true };
  });

  // ------------------------------------------------------------------ Submit (first draft, to the project managers)
  app.post<{ Params: { key: string } }>(`${base}/submit`, async (req) => {
    const sub = await find(req);
    if (sub.status !== 'draft') throw new HttpError(409, sub.status === 'review' ? 'This report has already been submitted.' : `This report had its final submit as ${sub.reference}.`);
    // Save what is on screen first, then check it is complete.
    if (req.body && typeof req.body === 'object') {
      const { errors } = await saveReport(sub, req.body);
      if (errors.length) throw new HttpError(400, 'Please check the site details', errors);
    }
    try {
      await submitForReview(sub);
    } catch (e) {
      if (e instanceof ReportError) throw new HttpError(400, e.message, e.details);
      throw e;
    }
    await audit(req, { action: 'submission.submit', summary: `Submitted site report ${sub.reference} for review` });
    req.log.info({ reference: sub.reference }, 'Site report submitted for review');
    return { ok: true, reference: sub.reference };
  });

  // ------------------------------------------------------------------ project manager: Final submit
  app.post<{ Params: { key: string } }>(`${base}/finalise`, async (req) => {
    const u = requireStaff(req);
    const sub = await find(req);
    editable(sub);
    if (req.body && typeof req.body === 'object') {
      const { errors } = await saveReport(sub, req.body);
      if (errors.length) throw new HttpError(400, 'Please check the site details', errors);
    }
    const before = sub.reference;
    let done: SubmissionRow;
    try {
      done = await finaliseReport(sub, u.name);
    } catch (e) {
      if (e instanceof ReportError) throw new HttpError(409, e.message, e.details);
      throw e;
    }
    await audit(req, { action: 'submission.finalise', summary: `Final submit of ${before} as ${done.reference}` });
    try {
      await ensurePdf(done);
    } catch (e) {
      req.log.error(e, `PDF for ${done.reference} failed (it will be made again when opened)`);
    }
    await refreshExcel();
    return { ok: true, id: done.id, reference: done.reference };
  });

  // The PDF, once a project manager has made the final submit (technicians open it from here).
  app.get<{ Params: { key: string }; Querystring: { download?: string } }>(`${base}/pdf`, async (req, reply) => {
    const sub = await find(req);
    if (sub.status !== 'final') throw new HttpError(400, 'The PDF is made when the project manager makes the final submit.');
    const pdf = await ensurePdf(sub);
    const name = pdfFileName(siteReport, sub).replace(/[^\x20-\x7e]/g, '-').replace(/"/g, '');
    return reply
      .type('application/pdf')
      .header('cache-control', 'no-store')
      .header('content-disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name}"`)
      .send(pdf);
  });
}

/** Name of the user who started a report, for the submission page. */
export async function ownerName(sub: SubmissionRow): Promise<{ name: string; technician: boolean } | null> {
  if (!sub.owner_id) return null;
  const u = await one<{ name: string; role: string }>('SELECT name, role FROM users WHERE id = $1', [sub.owner_id]);
  return u ? { name: u.name, technician: u.role === 'technician' } : null;
}
