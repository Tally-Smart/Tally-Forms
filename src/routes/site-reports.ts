import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { siteReport } from '../forms/site-report.js';
import { HttpError } from '../lib/errors.js';
import { jsonForScript, raw } from '../lib/html.js';
import { emailSubmission, ensurePdf, pdfFileName, refreshExcel, type SubmissionRow } from '../lib/submissions.js';
import { imageInfo } from '../site-report/image.js';
import {
  MAX_DRAWINGS, MAX_FILE_BYTES, MAX_PHOTOS, ReportError, addFile, cleanDetails, createReport, deleteFile, finaliseReport, finalProblems,
  getByToken, getFile, listFiles, saveReport,
} from '../site-report/model.js';

// Site Report, public side. Anyone with the form link can start a report; after that the
// report is reached only through its private link (/f/site-report/<token>).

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

async function report(req: FastifyRequest<{ Params: { token: string } }>): Promise<SubmissionRow> {
  const sub = await getByToken(req.params.token);
  if (!sub) throw new HttpError(404, 'This report link is not valid. It may have been deleted.');
  return sub;
}

function editable(sub: SubmissionRow) {
  if (sub.status !== 'draft') throw new HttpError(409, `This report was submitted as ${sub.reference} and can no longer be changed.`);
}

async function state(sub: SubmissionRow) {
  const files = await listFiles(sub.id);
  return {
    reference: sub.reference,
    status: sub.status,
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

export default async function siteReportRoutes(app: FastifyInstance) {
  const allowStart = limiter(config.submitPerHour);
  const allowUpload = limiter(600);

  // pdf.js turns PDF drawings into pictures in the browser. Served from the installed package.
  const pdfjs = path.join(path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'legacy', 'build');
  await app.register(fastifyStatic, { root: pdfjs, prefix: '/assets/vendor/pdfjs/', decorateReply: false, maxAge: 86_400_000, allowedPath: (p) => /^\/pdf(\.worker)?\.min\.mjs$/.test(p) });

  // Pictures arrive as the raw request body.
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES }, (_req, body, done) => done(null, body));

  app.get<{ Params: { token: string } }>(`/f/${siteReport.slug}/:token`, async (req, reply) => {
    const page = await fs.readFile(path.join(config.publicDir, 'forms', siteReport.page), 'utf8');
    const cfg = { slug: siteReport.slug, title: siteReport.title, prefix: siteReport.prefix, prefill: [] };
    const out = page.replace('<!--FORM_CONFIG-->', raw(`<script>window.TALLY_FORM=${jsonForScript(cfg)};</script>`).value);
    return reply
      .type('text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      // The link is private: keep it out of Referer headers and search engines.
      .header('referrer-policy', 'no-referrer')
      .header('x-robots-tag', 'noindex')
      .send(out);
  });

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

  app.get<{ Params: { token: string } }>('/api/site-reports/:token', async (req, reply) => {
    const sub = await report(req);
    return reply.header('cache-control', 'no-store').send(await state(sub));
  });

  app.put<{ Params: { token: string } }>('/api/site-reports/:token', async (req) => {
    const sub = await report(req);
    editable(sub);
    const { errors } = await saveReport(sub, req.body);
    if (errors.length) throw new HttpError(400, 'Please check the site details', errors);
    return { ok: true, saved_at: new Date().toISOString() };
  });

  app.post<{ Params: { token: string }; Querystring: { kind?: string; name?: string } }>('/api/site-reports/:token/files', async (req, reply) => {
    const sub = await report(req);
    editable(sub);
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

  app.get<{ Params: { token: string; fid: string } }>('/api/site-reports/:token/files/:fid', async (req, reply) => {
    const sub = await report(req);
    const f = await getFile(sub.id, req.params.fid);
    if (!f) throw new HttpError(404, 'Picture not found');
    // A file never changes once uploaded, so the browser can keep it.
    return reply.type(f.mime).header('cache-control', 'private, max-age=604800, immutable').send(f.bytes);
  });

  app.delete<{ Params: { token: string; fid: string } }>('/api/site-reports/:token/files/:fid', async (req) => {
    const sub = await report(req);
    editable(sub);
    await deleteFile(sub, req.params.fid);
    return { ok: true };
  });

  app.post<{ Params: { token: string } }>('/api/site-reports/:token/submit', async (req) => {
    const sub = await report(req);
    editable(sub);
    // Save what is on screen first, then check it is complete.
    if (req.body && typeof req.body === 'object') {
      const { errors } = await saveReport(sub, req.body);
      if (errors.length) throw new HttpError(400, 'Please check the site details', errors);
    }
    const problems = finalProblems(sub.data, await listFiles(sub.id));
    if (problems.length) throw new HttpError(400, 'The report is not complete yet', problems);
    let done: SubmissionRow;
    try {
      done = await finaliseReport(sub, String(sub.data.technician_name ?? 'Technician'));
    } catch (e) {
      if (e instanceof ReportError) throw new HttpError(409, e.message, e.details);
      throw e;
    }
    req.log.info({ reference: done.reference }, 'Site report submitted');
    // Make the PDF now so it can be downloaded straight away; email and Excel follow in the background.
    try {
      await ensurePdf(done);
    } catch (e) {
      req.log.error(e, `PDF for ${done.reference} failed (it will be made again when opened)`);
    }
    void (async () => {
      await emailSubmission(done).catch((e) => req.log.error(e, 'Email step failed'));
      await refreshExcel();
    })();
    return { ok: true, reference: done.reference };
  });

  app.get<{ Params: { token: string }; Querystring: { download?: string } }>('/api/site-reports/:token/pdf', async (req, reply) => {
    const sub = await report(req);
    if (sub.status !== 'final') throw new HttpError(400, 'The PDF is made when the report is submitted.');
    const pdf = await ensurePdf(sub);
    const name = pdfFileName(siteReport, sub).replace(/[^\x20-\x7e]/g, '-').replace(/"/g, '');
    return reply
      .type('application/pdf')
      .header('cache-control', 'no-store')
      .header('content-disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name}"`)
      .send(pdf);
  });
}
