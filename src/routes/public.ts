import type { FastifyInstance, FastifyReply } from 'fastify';
import { config } from '../config.js';
import { query } from '../db.js';
import { FORMS, getForm } from '../forms/registry.js';
import { normalizeSubmission } from '../forms/validate.js';
import { HttpError } from '../lib/errors.js';
import { html, jsonForScript, raw } from '../lib/html.js';
import { SlidingWindow } from '../lib/rate-limit.js';
import { createSubmission, emailTechnician, processSubmission, technicianEmail } from '../lib/submissions.js';
import { cleanCallout, createCallout, processCallout } from '../callouts/model.js';
import { notifyCallout } from '../callouts/notify.js';
import { COMPANIES, DEFAULT_COMPANY, formPath, getCompany, type Company } from '../companies.js';
import { formPage } from '../forms/company-page.js';
import { companyCard } from '../views/layout.js';
import type { FormDef } from '../forms/types.js';


// Simple per-IP limit on public submissions.
const submits = new SlidingWindow(3600_000);
const allowSubmit = (ip: string) => submits.take(ip, config.submitPerHour);

const HEAD = (title: string) => html`<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<link rel="icon" href="/assets/app/icon.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#141416">
<link rel="apple-touch-icon" href="/assets/app/apple-touch-icon.png">
<script src="/assets/app/app.js" defer></script>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/tally-forms.css">`;

/**
 * "Choose a form", in two steps: / shows one card per company in the Tally Solutions group (with
 * its logo); /f/<company> shows that company's form cards. Tally Solutions' form links stay /f/<form>.
 */
function landingPage(co: Company | null): string {
  const top = html`<header class="topbar">
  <a class="brand" href="/"><img class="mark" src="/assets/brand/tally-smart-mark.svg" alt=""><span><b>Tally <em>Smart</em></b> Portal</span></a>
  <span class="crumb">Field forms${co ? ` · ${co.name}` : ''}</span>
  <div class="topbar-actions"><button type="button" class="btn btn-ghost bar-btn" data-share="${co ? `/f/${co.id}` : '/'}" data-share-title="${co ? `${co.name} – field forms` : 'Tally Smart Portal – field forms'}" title="Share the link to this page">Share</button><button type="button" class="btn btn-ghost bar-btn" data-install hidden>Install app</button><a class="btn btn-primary bar-btn" href="/admin">Portal Login</a></div>
</header>`;
  const body = co
    ? html`<div class="co-head"><a class="btn btn-ghost" href="/">← All companies</a><img src="/${co.badge}" alt=""><h1>${co.name}</h1></div>
  <p class="intro">Choose a form. Fill it in on your phone, tablet or computer and get it signed on the spot.</p>
  <div class="choose">${FORMS.map((f) => {
    // Site reports are only in the backend: technicians and project managers sign in first.
    const signIn = f.kind === 'site-report';
    const href = signIn ? `/admin/site-reports/new${co.id === DEFAULT_COMPANY ? '' : `?company=${co.id}`}` : formPath(co.id, f.slug);
    return html`<a class="choice" href="${href}">
      <span class="kick">${f.prefix}${signIn ? ' · Sign-in needed' : ''}</span><h2>${f.title}</h2><p>${f.description}</p>
      <ul>${f.sections.map((s) => html`<li>${s.title}</li>`)}</ul>
      <span class="btn btn-primary go">${signIn ? 'Sign in to start →' : 'Open form →'}</span></a>`;
  })}</div>`
    : html`<div class="title"><h1>Choose a form</h1></div>
  <p class="intro">First pick the company in the Group of Companies, then the form.</p>
  <div class="co-cards">${COMPANIES.map((c) => companyCard(c, `/f/${c.id}`))}</div>`;
  return html`<!DOCTYPE html><html lang="en"><head>${HEAD(co ? `Field Forms – ${co.name}` : 'Field Forms – Tally Smart Portal')}</head><body>
${top}
<main class="home">
  ${body}
  <footer class="foot"><span>Tally Solutions (Pty) Ltd · Irene, Pretoria</span><span>www.tallysolutions.co.za</span></footer>
</main></body></html>`.value;
}

export default async function publicRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => ({ ok: true }));

  app.get('/', async (_req, reply) => reply.type('text/html; charset=utf-8').send(landingPage(null)));

  const sendForm = async (reply: FastifyReply, def: FormDef, company: Company) => {
    const page = await formPage(def, company);
    const cfg = {
      slug: def.slug,
      title: def.title,
      prefix: def.prefix,
      company: company.id,
      companyName: company.name,
      prefill: def.fields.filter((f) => f.prefill).map((f) => ({ name: f.name, label: f.label })),
    };
    const out = page.replace('<!--FORM_CONFIG-->', raw(`<script>window.TALLY_FORM=${jsonForScript(cfg)};</script>`).value);
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(out);
  };

  // Tally Solutions' forms keep their old links: /f/<form>.
  app.get<{ Params: { slug: string } }>('/f/:slug', async (req, reply) => {
    // /f/<company>: that company's form cards (step 2 of "Choose a form").
    const co = getCompany(req.params.slug);
    if (co) return reply.type('text/html; charset=utf-8').send(landingPage(co));
    const def = getForm(req.params.slug);
    if (!def) throw new HttpError(404, 'Form not found');
    return sendForm(reply, def, COMPANIES[0]);
  });

  // The other group companies: /f/amabutho/signoff-handover, /f/ts-networking/callout…
  app.get<{ Params: { company: string; slug: string } }>('/f/:company/:slug', async (req, reply) => {
    const company = getCompany(req.params.company);
    const def = getForm(req.params.slug);
    if (!company || !def) throw new HttpError(404, 'Form not found');
    if (company.id === DEFAULT_COMPANY) return reply.redirect(`/f/${def.slug}`);
    if (def.kind === 'site-report') return reply.redirect(`/admin/site-reports/new?company=${company.id}`);
    return sendForm(reply, def, company);
  });

  // Names for the Technician / Trainer boxes on the forms (public/assets/people-list.js, v0.1.117): everyone
  // with an active portal login, Tally employees and service providers. Names only. Signed-in people only, so
  // a public link opened by a client shows no staff names.
  app.get('/api/people', async (req, reply) => {
    if (!req.user) return reply.status(401).send({ names: [] });
    const rows = await query<{ name: string }>(
      `SELECT min(btrim(name)) AS name FROM users WHERE active AND btrim(name) <> '' GROUP BY lower(btrim(name)) ORDER BY 1`,
    );
    return reply.header('cache-control', 'no-store').send({ names: rows.rows.map((r) => r.name) });
  });

  app.post<{ Params: { slug: string } }>('/api/forms/:slug/submissions', async (req, reply) => {
    const def = getForm(req.params.slug);
    if (!def || def.kind === 'site-report') throw new HttpError(404, 'Form not found');
    const body = (req.body ?? {}) as { data?: unknown; hp?: unknown; ms?: unknown; photos?: unknown; company?: unknown };
    // Which group company's form this came from. Missing (older pages still open) = Tally Solutions.
    const company = body.company === undefined || body.company === '' ? COMPANIES[0] : getCompany(body.company);
    if (!company) throw new HttpError(400, 'Unknown company');
    // Spam traps: a hidden field people never see, and forms filled in impossibly fast.
    if ((typeof body.hp === 'string' && body.hp !== '') || (typeof body.ms === 'number' && body.ms < 2500)) {
      req.log.warn({ ip: req.ip }, 'Submission rejected as spam');
      throw new HttpError(400, 'The form could not be submitted. Please try again.');
    }
    if (!allowSubmit(req.ip)) throw new HttpError(429, 'Too many submissions from this device. Please try again later.');
    if (def.kind === 'callout') {
      // A client's callout: saved with its photos, then PDF, email to the people set for the form
      // and Excel happen in the background. The client is not emailed (v0.1.77).
      const c = cleanCallout(body.data, body.photos);
      if (c.errors.length) throw new HttpError(400, 'Please check the form', c.errors);
      const sub = await createCallout(c.data, c.photos, { ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') }, company.id);
      req.log.info({ reference: sub.reference, photos: c.photos.length }, 'Callout logged');
      void processCallout(sub.id);
      notifyCallout('new', sub.id, null);
      return reply.status(201).send({ reference: sub.reference, review: false });
    }
    const { data, errors } = normalizeSubmission(def, body.data);
    if (errors.length) throw new HttpError(400, 'Please check the form', errors);
    // Sent from a signed-in browser: remember who, so it shows under their Submissions (v0.1.117).
    const sub = await createSubmission(def, data, { ip: req.ip, userAgent: String(req.headers['user-agent'] ?? ''), ownerId: req.user?.id ?? null }, company.id);
    req.log.info({ reference: sub.reference, review: sub.review }, 'Form submitted');
    // Forms that need review stop here: a project manager makes the final submit and sends it.
    // Otherwise PDF, email and Excel happen in the background so the person is not kept waiting.
    if (!sub.review) void processSubmission(sub.id);
    // The technician's draft copy (if they gave their email) goes out in the background too.
    const techEmail = sub.review ? technicianEmail({ data }) : null;
    if (techEmail) void emailTechnician(sub.id, 'draft');
    return reply.status(201).send({ reference: sub.reference, review: sub.review, techEmail });
  });
}
