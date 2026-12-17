import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { registerAuth } from './auth.js';
import { HttpError } from './lib/errors.js';
import publicRoutes from './routes/public.js';
import authRoutes from './routes/auth.js';
import adminPages from './routes/admin-pages.js';
import adminApi from './routes/admin-api.js';
import appInstallRoutes from './routes/app-install.js';
import suggestionRoutes from './routes/suggestions.js';
import siteReportRoutes from './routes/site-reports.js';
import calloutRoutes from './routes/callouts.js';
import notificationRoutes from './routes/notifications.js';
import leaveRoutes from './routes/leave.js';
import overtimeRoutes from './routes/overtime.js';
import managerRoutes from './routes/manager.js';
import managerRightsRoutes from './routes/manager-rights.js';
import subcontractorRoutes from './routes/subcontractors.js';
import employeeDocRoutes from './routes/employee-docs.js';
import portalRoutes from './routes/portal.js';
import employeeRoutes from './routes/employees.js';
import suggestionBoxRoutes from './routes/suggestion-box.js';
import newsRoutes from './routes/news.js';
import projectRoutes from './routes/projects.js';
import cardSlipRoutes from './routes/card-slips.js';
import addonRoutes from './addons/registry.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.logLevel },
    // Exactly one proxy (nginx) in front: trust only its X-Forwarded-For entry, so nobody can
    // fake their IP to get round the sign-in and submission limits (lesson from the Moxa platform).
    trustProxy: (_addr: string, hop: number) => hop === 0,
    bodyLimit: 12_000_000, // signatures from up to 20 attendees; callout photos (shrunk on the phone)
  });

  await app.register(cookie);
  registerAuth(app);

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    if (!reply.getHeader('x-frame-options')) reply.header('x-frame-options', 'SAMEORIGIN');
    return payload;
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message, details: err.details });
    if (err.statusCode === 413) return reply.status(413).send({ error: req.url.includes('/certificates') ? 'That PDF is too large (10 MB at most).' : 'The form is too large to send. Try fewer or smaller signatures.' });
    if (err.code === '23505') return reply.status(409).send({ error: 'That already exists' });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    req.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong on the server' });
  });

  await app.register(fastifyStatic, {
    root: path.join(config.publicDir, 'assets'),
    prefix: '/assets/',
    // Browsers re-check each time (unchanged files answer "304 Not Modified"), so after
    // a deploy everyone gets the new form script straight away, not up to an hour later.
    maxAge: 0,
  });
  await app.register(publicRoutes);
  await app.register(authRoutes);
  await app.register(adminPages);
  await app.register(adminApi);
  await app.register(appInstallRoutes);
  await app.register(suggestionRoutes);
  await app.register(siteReportRoutes);
  await app.register(calloutRoutes);
  await app.register(notificationRoutes);
  await app.register(leaveRoutes);
  await app.register(overtimeRoutes);
  await app.register(managerRoutes);
  await app.register(managerRightsRoutes);
  await app.register(subcontractorRoutes);
  await app.register(employeeDocRoutes);
  await app.register(portalRoutes);
  await app.register(employeeRoutes);
  await app.register(suggestionBoxRoutes);
  await app.register(newsRoutes);
  await app.register(projectRoutes);
  await app.register(cardSlipRoutes);
  // Add-ons (e.g. Tasks): each can be switched off by the developer or left out with ADDON_<ID>=off.
  await app.register(addonRoutes);

  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/">Tally Smart Portal</a></p>');
    return reply.status(404).send({ error: 'Not found' });
  });
  return app;
}
