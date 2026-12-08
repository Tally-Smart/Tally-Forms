import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { FORMS, getForm } from '../forms/registry.js';
import { normalizeSubmission } from '../forms/validate.js';
import { HttpError } from '../lib/errors.js';
import { html, jsonForScript, raw } from '../lib/html.js';
import { createSubmission, processSubmission } from '../lib/submissions.js';

// Simple per-IP limit on public submissions.
const hits = new Map<string, number[]>();
function allowSubmit(ip: string): boolean {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < 3600_000);
  if (list.length >= config.submitPerHour) {
    hits.set(ip, list);
    return false;
  }
  list.push(now);
  hits.set(ip, list);
  return true;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of hits) if (!list.some((t) => now - t < 3600_000)) hits.delete(ip);
}, 600_000).unref();

const HEAD = (title: string) => html`<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<link rel="icon" href="/assets/tally-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/tally-forms.css">`;

function landingPage(): string {
  return html`<!DOCTYPE html><html lang="en"><head>${HEAD('Field Forms – Tally Solutions')}</head><body>
<div class="page">
  <nav class="topnav"><span></span><a href="/admin">Backend sign-in →</a></nav>
  <article class="sheet">
    <header class="doc-head">
      <div class="brand"><img src="/assets/tally-logo-light.png" alt="Tally Solutions – count on experience"></div>
      <div class="doc-title"><span class="kicker">TALLY SOLUTIONS</span><h1>Field Forms</h1><div class="doc-no">SITE PAPERWORK</div></div>
    </header>
    <div class="doc-bar"></div>
    <p class="doc-intro">Fill these in on your phone or tablet and get them signed on the spot.</p>
    <div class="doc-body"><section class="sec">
      <h2 class="sec-h"><span class="badge">01</span>Choose a form</h2>
      <div class="choose">${FORMS.map(
        (f) => html`<a class="choice" href="/f/${f.slug}">
          <span class="kick">Form ${f.prefix}</span><h2>${f.title}</h2><p>${f.description}</p>
          <ul>${f.sections.map((s) => html`<li>${s.title}</li>`)}</ul>
          <span class="btn btn-primary go">Open form →</span></a>`,
      )}</div>
    </section></div>
    <footer class="doc-foot"><span>Tally Solutions (Pty) Ltd · Irene, Pretoria</span><span>www.tallysolutions.co.za</span></footer>
  </article>
</div></body></html>`.value;
}

export default async function publicRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => ({ ok: true }));

  app.get('/', async (_req, reply) => reply.type('text/html').send(landingPage()));

  app.get<{ Params: { slug: string } }>('/f/:slug', async (req, reply) => {
    const def = getForm(req.params.slug);
    if (!def) throw new HttpError(404, 'Form not found');
    const page = await fs.readFile(path.join(config.publicDir, 'forms', def.page), 'utf8');
    const cfg = {
      slug: def.slug,
      title: def.title,
      prefix: def.prefix,
      prefill: def.fields.filter((f) => f.prefill).map((f) => ({ name: f.name, label: f.label })),
    };
    const out = page.replace('<!--FORM_CONFIG-->', raw(`<script>window.TALLY_FORM=${jsonForScript(cfg)};</script>`).value);
    return reply.type('text/html').header('cache-control', 'no-store').send(out);
  });

  app.post<{ Params: { slug: string } }>('/api/forms/:slug/submissions', async (req, reply) => {
    const def = getForm(req.params.slug);
    if (!def) throw new HttpError(404, 'Form not found');
    const body = (req.body ?? {}) as { data?: unknown; hp?: unknown; ms?: unknown };
    // Spam traps: a hidden field people never see, and forms filled in impossibly fast.
    if ((typeof body.hp === 'string' && body.hp !== '') || (typeof body.ms === 'number' && body.ms < 2500)) {
      req.log.warn({ ip: req.ip }, 'Submission rejected as spam');
      throw new HttpError(400, 'The form could not be submitted. Please try again.');
    }
    if (!allowSubmit(req.ip)) throw new HttpError(429, 'Too many submissions from this device. Please try again later.');
    const { data, errors } = normalizeSubmission(def, body.data);
    if (errors.length) throw new HttpError(400, 'Please check the form', errors);
    const sub = await createSubmission(def, data, { ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });
    req.log.info({ reference: sub.reference }, 'Form submitted');
    // PDF, email and Excel happen in the background so the person is not kept waiting.
    void processSubmission(sub.id);
    return reply.status(201).send({ reference: sub.reference });
  });
}
