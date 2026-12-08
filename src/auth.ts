import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';
import { one, query } from './db.js';
import { randomToken, sha256 } from './lib/crypto.js';
import { HttpError } from './lib/errors.js';

export const SESSION_COOKIE = 'tf_session';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

export async function createSession(req: FastifyRequest, reply: FastifyReply, userId: string): Promise<void> {
  const token = randomToken();
  const expires = new Date(Date.now() + config.sessionTtlHours * 3600_000);
  await query('INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent) VALUES ($1, $2, $3, $4, $5)', [
    sha256(token), userId, expires, req.ip, String(req.headers['user-agent'] ?? '').slice(0, 300),
  ]);
  reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, expires });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** Resolve the session cookie to a user. Sessions slide: each use pushes expiry forward. */
async function userFromToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const hash = sha256(token);
  const row = await one<SessionUser & { expires_at: Date }>(
    `SELECT u.id, u.email, u.name, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`,
    [hash],
  );
  if (!row) return null;
  const newExpiry = Date.now() + config.sessionTtlHours * 3600_000;
  if (newExpiry - row.expires_at.getTime() > 3600_000) {
    await query('UPDATE sessions SET expires_at = $2 WHERE token_hash = $1', [hash, new Date(newExpiry)]);
  }
  return { id: row.id, email: row.email, name: row.name };
}

export function registerAuth(app: FastifyInstance): void {
  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req) => {
    // Public form pages and assets never need the session lookup.
    if (req.url.startsWith('/admin') || req.url.startsWith('/api/')) {
      req.user = await userFromToken(req.cookies[SESSION_COOKIE]);
    }
    // CSRF protection: state-changing requests must come from our own pages.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin) {
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {
          /* "null" or malformed */
        }
        if (host !== req.headers.host) throw new HttpError(403, 'Cross-site request blocked');
      }
    }
  });
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  return req.user;
}
