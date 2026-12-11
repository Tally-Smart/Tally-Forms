// Security headers and checks applied to every response (pen-test findings, 2026-12-11).
//
// - Strict-Transport-Security: browsers always use HTTPS for this site (only when served over HTTPS).
// - Content-Security-Policy: only our own scripts run. No inline scripts anywhere: page scripts live
//   in /assets, and form settings travel as a JSON data block (see formConfigScript).
// - Private pages and API answers are never stored by the browser or a proxy (shared office PCs).
// - Changes (POST/PUT/PATCH/DELETE) coming from another website are refused (cross-site request forgery).
//
// CSP_MODE=enforce (default) | report (only log what would be blocked) | off. Use "report" as a
// quick way back if a page ever breaks after a deploy, then tell the developer.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.js';

export type CspMode = 'enforce' | 'report' | 'off';

export function cspMode(): CspMode {
  const v = (process.env.CSP_MODE ?? '').trim().toLowerCase();
  return v === 'report' || v === 'off' ? v : 'enforce';
}

/** True when the site is served over HTTPS (HSTS and upgrade-insecure-requests only make sense then). */
export function servedOverHttps(): boolean {
  return config.cookieSecure || config.publicUrl.startsWith('https://');
}

export function contentSecurityPolicy(): string {
  const parts = [
    "default-src 'self'",
    "script-src 'self'",
    // style="" attributes are used throughout the pages (progress rings, widths); styles cannot run code.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "frame-src 'self' blob:",
    "frame-ancestors 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    'report-uri /api/csp-report',
  ];
  if (servedOverHttps()) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}

export const PERMISSIONS_POLICY = 'camera=(self), microphone=(self), geolocation=(self), payment=(), usb=(), serial=(), bluetooth=(), interest-cohort=()';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** A change request that a browser sent on behalf of another website. */
export function isCrossSiteChange(req: Pick<FastifyRequest, 'method' | 'headers'>): boolean {
  if (SAFE_METHODS.has(req.method)) return false;
  const fetchSite = String(req.headers['sec-fetch-site'] ?? '');
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return true;
  const origin = req.headers.origin;
  if (!origin) return false; // not sent by a browser form/script on another site (e.g. curl, health checks)
  if (origin === 'null') return true;
  try {
    return new URL(origin).host !== String(req.headers.host ?? '');
  } catch {
    return true;
  }
}

export function registerSecurity(app: FastifyInstance): void {
  const mode = cspMode();
  const https = servedOverHttps();

  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/api/csp-report') return;
    if (isCrossSiteChange(req)) {
      req.log.warn({ origin: req.headers.origin, site: req.headers['sec-fetch-site'], url: req.url }, 'cross-site change refused');
      return reply.status(403).send({ error: 'Refused: this request came from another website.' });
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    if (!reply.getHeader('x-frame-options')) reply.header('x-frame-options', 'SAMEORIGIN');
    reply.header('permissions-policy', PERMISSIONS_POLICY);
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('x-permitted-cross-domain-policies', 'none');
    reply.removeHeader('x-powered-by');
    if (https) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (mode !== 'off' && !reply.getHeader('content-security-policy') && !reply.getHeader('content-security-policy-report-only')) {
      reply.header(mode === 'report' ? 'content-security-policy-report-only' : 'content-security-policy', contentSecurityPolicy());
    }
    // Backend pages, API answers and employee files: never kept in the browser cache or by a proxy,
    // so the back button or a shared PC can't show them after sign-out. Routes that set their own
    // cache rule (e.g. news pictures) keep it.
    const url = req.url;
    if (!reply.getHeader('cache-control') && (url.startsWith('/admin') || url.startsWith('/api/'))) reply.header('cache-control', 'no-store');
    return payload;
  });

  // Browsers post here when the policy blocks something: logged so a problem can be found quickly.
  const reports = { count: 0, since: Date.now() };
  app.addContentTypeParser(['application/csp-report', 'application/reports+json'], { parseAs: 'string', bodyLimit: 16_384 }, (_req, body, done) => {
    try {
      done(null, JSON.parse(String(body)));
    } catch {
      done(null, {});
    }
  });
  app.post('/api/csp-report', { bodyLimit: 16_384 }, async (req, reply) => {
    if (Date.now() - reports.since > 60_000) Object.assign(reports, { count: 0, since: Date.now() });
    if (++reports.count <= 30) {
      const r = (req.body as any)?.['csp-report'] ?? req.body;
      req.log.warn({ csp: { blocked: r?.['blocked-uri'] ?? r?.blockedURL, directive: r?.['violated-directive'] ?? r?.effectiveDirective, page: r?.['document-uri'] ?? r?.documentURL } }, 'content security policy report');
    }
    return reply.status(204).send();
  });
}
