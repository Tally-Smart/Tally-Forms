import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireUser } from '../auth.js';
import { config } from '../config.js';
import { siteReport } from '../forms/site-report.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { jsonForScript, raw } from '../lib/html.js';
import { ensurePdf, getSubmission, pdfFileName, refreshExcel, type SubmissionRow } from '../lib/submissions.js';
import { imageInfo } from '../site-report/image.js';
import {
  MAX_DRAWINGS, MAX_FILE_BYTES, MAX_PHOTOS, ReportError, addFile, cleanDetails, createReport, deleteFile, finaliseReport,
  getByToken, getFile, listFiles, saveReport, submitForReview,
} from '../site-report/model.js';

// Site Report.
// Technician (public): anyone with the form link can start a report; after that it is reached only
//   through its private link (/f/site-report/<token>). They add drawings and photos, then press Submit:
//   the report goes to the project managers as a first draft and the link can no longer change it.
// Project manager (backend, signed in): /admin/site-reports/<id> opens the same editor. They correct
//   anything (drawings, photos, marks, descriptions) and make the Final submit: reference, PDF, Excel.
//   Then Email now on the submission page, as for the other forms.

type Mode = 'tech' | 'pm';

/** Per-IP limits: reports started, and photos/drawings uploaded, per hour. */
function limiter(perHour: number) {
  const hits = new Map<string, number[]>();
  setInterval(() => {
    const now = Date.now();
    for (const [ip, list] of hits) if (!list.some((t) => now - t < 3600_000)) hits.delete(ip);
  }, 600_000).unref();
  return (ip: string) => {
    const now = Date.now();
    const list = (hits.get(ip) ?? []).filter((t) => now - t < 3600_000);
    const ok = list.length < perHour;
    if (ok) list.push(now);
    hits.set(ip, list);
    return ok;
  };
}

/** Technicians edit only before they submit; project managers until the final submit. */
function canEdit(sub: SubmissionRow, mode: Mode): boolean {
  return mode === 'tech' ? sub.status === 'draft' : sub.status === 'draft' || sub.status === 'review';
}

function editable(sub: SubmissionRow, mode: Mode) {
  if (canEdit(sub, mode)) return;
  if (sub.status === 'review') throw new HttpError(409, 'This report has been submitted to the project managers and can no longer be changed here.');
  throw new HttpError(409, `This report had its final submit as ${sub.reference} and can no longer be changed.`);
}

async function state(sub: SubmissionRow, mode: Mode) {
  const files = await listFiles(sub.id);
  return {
    reference: sub.reference,
    status: sub.status,
    editable: canEdit(sub, mode),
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
        pin: f.pin_drawing && f.pin_x !== null && f.pin_y !== null ? { drawing: f.pin_drawing, x: f.pin_x, y: f.pin_y } : null,
      })),
    limits: { drawings: MAX_DRAWINGS, photos: MAX_PHOTOS, bytes: MAX_FILE_BYTES },
  };
}

async function editorPage(cfg: Record<string, unknown>): Promise<string> {
  const page = await fs.readFile(path.join(config.publicDir, 'forms', siteReport.page), 'utf8');
  return page.replace('<!--FORM_CONFIG-->', raw(`<script>window.TALLY_FORM=${jsonForScript(cfg)};</script>`).value);
}

export default async function siteReportRoutes(app: FastifyInstance) {
  const allowStart = limiter(config.submitPerHour);
  const allowUpload = limiter(600);

  // pdf.js turns PDF drawings into pictures in the browser. Served from the installed package.
  const pdfjs = path.join(path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'legacy', 'build');
  await app.register(fastifyStatic, { root: pdfjs, prefix: '/assets/vendor/pdfjs/', decorateReply: false, maxAge: 86_400_000, allowedPath: (p) => /^\/pdf(\.worker)?\.min\.mjs$/.test(p) });

  // Pictures arrive as the raw request body.
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES }, (_req, body, done) => done(null, body));

  // ------------------------------------------------------------------ pages
  app.get<{ Params: { token: string } }>(`/f/${siteReport.slug}/:token`, async (_req, reply) => {
    const out = await editorPage({ slug: siteReport.slug, title: siteReport.title, prefix: siteReport.prefix, prefill: [], mode: 'tech' });
    return reply
      .type('text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      // The link is private: keep it out of Referer headers and search engines.
      .header('referrer-policy', 'no-referrer')
      .header('x-robots-tag', 'noindex')
      .send(out);
  });

  app.get<{ Params: { id: string } }>('/admin/site-reports/:id', async (req, reply) => {
    if (!req.user) return reply.redirect(`/admin/login?next=${encodeURIComponent(req.url)}${req.sessionIdleExpired ? '&idle=1' : ''}`);
    const sub = await getSubmission(req.params.id);
    if (!sub || sub.form_slug !== siteReport.slug) return reply.status(404).send('Not found');
    if (sub.status === 'final') return reply.redirect(`/admin/submissions/${sub.id}`);
    const out = await editorPage({
      slug: siteReport.slug, title: siteReport.title, prefix: siteReport.prefix, prefill: [], mode: 'pm',
      id: sub.id, user: req.user.name, back: `/admin/submissions/${sub.id}`,
    });
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(out);
  });

  // ------------------------------------------------------------------ technician: start
  app.post('/api/site-reports', async (req, reply) => {
    const body = (req.body ?? {}) as { details?: unknown; hp?: unknown };
    if (typeof body.hp === 'string' && body.hp !== '') throw new HttpError(400, 'The report could not be started. Please try again.');
    if (!allowStart(req.ip)) throw new HttpError(429, 'Too many reports started from this device. Please try again later.');
    const { data, errors } = cleanDetails(body.details, true);
    if (errors.length) throw new HttpError(400, 'Please check the site details', errors);
    const r = await createReport(data, { ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });
    req.log.info({ reference: r.reference }, 'Site report started');
    return reply.status(201).send({ token: r.token, reference: r.reference });
  });

  // ------------------------------------------------------------------ editing, for both
  // Technician: /api/site-reports/<token>/…   Project manager: /api/admin/site-reports/<id>/…
  const sides: { mode: Mode; base: string; find: (req: FastifyRequest<{ Params: { key: string } }>) => Promise<SubmissionRow> }[] = [
    {
      mode: 'tech',
      base: '/api/site-reports/:key',
      find: async (req) => {
        const sub = await getByToken(req.params.key);
        if (!sub) throw new HttpError(404, 'This report link is not valid. It may have been deleted.');
        return sub;
      },
    },
    {
      mode: 'pm',
      base: '/api/admin/site-reports/:key',
      find: async (req) => {
        requireUser(req);
        const sub = await getSubmission(req.params.key);
        if (!sub || sub.form_slug !== siteReport.slug) throw new HttpError(404, 'Report not found');
        return sub;
      },
    },
  ];

  for (const { mode, base, find } of sides) {
    type Req<P = object> = FastifyRequest<{ Params: { key: string } & P; Querystring: { kind?: string; name?: string; download?: string } }>;

    app.get(base, async (req: Req, reply: FastifyReply) => {
      const sub = await find(req);
      return reply.header('cache-control', 'no-store').send(await state(sub, mode));
    });

    app.put(base, async (req: Req) => {
      const sub = await find(req);
      editable(sub, mode);
      const { errors } = await saveReport(sub, req.body);
      if (errors.length) throw new HttpError(400, 'Please check the site details', errors);
      return { ok: true, saved_at: new Date().toISOString() };
    });

    app.post(`${base}/files`, async (req: Req, reply: FastifyReply) => {
      const sub = await find(req);
      editable(sub, mode);
      if (!allowUpload(req.ip)) throw new HttpError(429, 'Too many uploads from this device. Please try again later.');
      const kind = req.query.kind === 'drawing' ? 'drawing' : req.query.kind === 'photo' ? 'photo' : null;
      if (!kind) throw new HttpError(400, 'Say whether this is a drawing or a photo');
      const bytes = req.body;
      if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'Send the picture as a JPEG, PNG or WebP image');
      const info = imageInfo(bytes);
      if (!info) throw new HttpError(400, 'That file is not a picture this form can use (JPEG, PNG or WebP).');
      try {
        const f = await addFile(sub, kind, info, bytes, String(req.query.name ?? ''));
        return reply.status(201).send({ id: f.id, width: f.width, height: f.height, name: f.name });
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
      editable(sub, mode);
      await deleteFile(sub, req.params.fid);
      return { ok: true };
    });
  }

  // ------------------------------------------------------------------ technician: Submit (first draft)
  app.post<{ Params: { key: string } }>('/api/site-reports/:key/submit', async (req) => {
    const sub = await sides[0].find(req);
    editable(sub, 'tech');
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
    req.log.info({ reference: sub.reference }, 'Site report submitted for review');
    return { ok: true, reference: sub.reference };
  });

  // ------------------------------------------------------------------ project manager: Final submit
  app.post<{ Params: { key: string } }>('/api/admin/site-reports/:key/finalise', async (req) => {
    const sub = await sides[1].find(req);
    editable(sub, 'pm');
    if (req.body && typeof req.body === 'object') {
      const { errors } = await saveReport(sub, req.body);
      if (errors.length) throw new HttpError(400, 'Please check the site details', errors);
    }
    const before = sub.reference;
    let done: SubmissionRow;
    try {
      done = await finaliseReport(sub, requireUser(req).name);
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

  // The technician can open the PDF from their link once the project manager has made the final submit.
  app.get<{ Params: { key: string }; Querystring: { download?: string } }>('/api/site-reports/:key/pdf', async (req, reply) => {
    const sub = await sides[0].find(req);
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
