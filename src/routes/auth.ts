import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SESSION_COOKIE, createSession, destroySession, hasManagerRights, idleMinutesText, requireUser } from '../auth.js';
import { config } from '../config.js';
import { one, query } from '../db.js';
import { audit } from '../lib/audit.js';
import { DUMMY_HASH, PASSWORD_MIN_LENGTH, hashPassword, sha256, verifyPassword } from '../lib/crypto.js';
import { HttpError, parse } from '../lib/errors.js';

// Too many failures from one IP -> wait 15 minutes.
const FAIL_WINDOW_MS = 15 * 60_000;
const FAIL_LIMIT = 10;
const failures = new Map<string, number[]>();
function recentFailures(ip: string): number[] {
  const now = Date.now();
  const list = (failures.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
  failures.set(ip, list);
  return list;
}

export default async function authRoutes(app: FastifyInstance) {
  app.post('/api/auth/login', async (req, reply) => {
    const body = parse(z.object({ email: z.string().trim().toLowerCase().min(1), password: z.string().min(1) }), req.body);
    if (recentFailures(req.ip).length >= FAIL_LIMIT) throw new HttpError(429, 'Too many failed sign-in attempts. Wait 15 minutes and try again.');
    const user = await one('SELECT id, name, password_hash, active, is_developer, is_manager, role FROM users WHERE email = $1', [body.email]);
    const ok = await verifyPassword(body.password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok || !user.active) {
      recentFailures(req.ip).push(Date.now());
      await audit(req, { action: 'auth.login_failed', summary: `Failed sign-in for ${body.email}${user && !user.active ? ' (account disabled)' : ''}` });
      throw new HttpError(401, 'Incorrect email or password');
    }
    failures.delete(req.ip);
    await createSession(req, reply, user.id);
    await query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    req.user = { id: user.id, email: body.email, name: user.name, isDeveloper: user.is_developer, isManager: hasManagerRights(user), isTechnician: user.role === 'technician' };
    await audit(req, { action: 'auth.login', summary: `${user.name} signed in` });
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const idle = (req.body as { reason?: unknown } | undefined)?.reason === 'idle';
    if (req.user) {
      await audit(req, idle
        ? { action: 'auth.idle_logout', summary: `${req.user.name} was signed out after ${idleMinutesText()} without activity` }
        : { action: 'auth.logout', summary: `${req.user.name} signed out` });
    }
    await destroySession(req, reply);
    return { ok: true };
  });

  // "Still here": the backend page sends this while the user is typing or moving the mouse
  // without otherwise talking to the server, so their sign-in stays open. The lookup in
  // registerAuth already marked the session as active.
  app.post('/api/auth/ping', async (req) => {
    requireUser(req);
    return { ok: true, idleMinutes: config.sessionIdleMinutes };
  });

  app.post('/api/auth/password', async (req) => {
    const u = requireUser(req);
    const body = parse(
      z.object({
        current: z.string().min(1, 'is required'),
        next: z.string().min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`).max(200),
      }),
      req.body,
    );
    const row = await one('SELECT password_hash FROM users WHERE id = $1', [u.id]);
    if (!row || !(await verifyPassword(body.current, row.password_hash))) throw new HttpError(400, 'Your current password is incorrect');
    await query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [u.id, await hashPassword(body.next)]);
    await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [u.id, sha256(req.cookies[SESSION_COOKIE] ?? '')]);
    await audit(req, { action: 'user.password_change', summary: `${u.name} changed their password` });
    return { ok: true };
  });
}
