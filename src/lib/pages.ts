import type { FastifyReply, FastifyRequest } from 'fastify';
import { TECH_HOME, type SessionUser } from '../auth.js';

// Shared helpers for backend HTML pages (used by every route file that renders a page).

/** Send a rendered backend page. Never cached: pages show live data and who is signed in. */
export const sendPage = (reply: FastifyReply, page: string) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(page);

/** The sign-in address that brings the person back here afterwards (and says why, after an idle sign-out). */
export const loginUrl = (req: FastifyRequest) => `/admin/login?next=${encodeURIComponent(req.url)}${req.sessionIdleExpired ? '&idle=1' : ''}`;

/** Send the visitor to sign in. */
export const toLogin = (req: FastifyRequest, reply: FastifyReply) => reply.redirect(loginUrl(req));

/** Anyone signed in, or null after redirecting to the sign-in page. */
export function pageUser(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  if (req.user) return req.user;
  void toLogin(req, reply);
  return null;
}

/** Tally employees only: service providers (technicians) are sent to their Service Provider portal, and nobody signed in to the sign-in page. */
export function staffPageUser(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  if (req.user && !req.user.isTechnician) return req.user;
  if (req.user) {
    void reply.redirect(TECH_HOME);
    return null;
  }
  void toLogin(req, reply);
  return null;
}
