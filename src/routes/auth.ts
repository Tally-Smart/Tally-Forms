import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SESSION_COOKIE, VIEW_AS, VIEW_AS_LABEL, createSession, destroySession, CARDS_OFF_SQL, roleFlags, idleMinutesText, requireUser } from '../auth.js';
import { config } from '../config.js';
import { one, query } from '../db.js';
import { audit } from '../lib/audit.js';
import { DUMMY_HASH, PASSWORD_MIN_LENGTH, hashPassword, sha256, verifyPassword } from '../lib/crypto.js';
import { HttpError, parse } from '../lib/errors.js';
import { SlidingWindow } from '../lib/rate-limit.js';
import { longDate, maxAgeText, nextChangeDue, passwordDue } from '../lib/password-age.js';

// Too many failures from one IP -> wait 15 minutes.
const FAIL_WINDOW_MS = 15 * 60_000;
const FAIL_LIMIT = 10;
const failures = new SlidingWindow(FAIL_WINDOW_MS);

export default async function authRoutes(app: FastifyInstance) {
  app.post('/api/auth/login', async (req, reply) => {
    const body = parse(z.object({ email: z.string().trim().toLowerCase().min(1), password: z.string().min(1) }), req.body);
    if (failures.count(req.ip) >= FAIL_LIMIT) throw new HttpError(429, 'Too many failed sign-in attempts. Wait 15 minutes and try again.');
    const user = await one(`SELECT u.id, u.name, u.password_hash, u.password_changed_at, u.active, u.is_developer, u.is_manager, u.is_super_manager, u.role, ${CARDS_OFF_SQL} FROM users u WHERE u.email = $1`, [body.email]);
    const ok = await verifyPassword(body.password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok || !user.active) {
      failures.hit(req.ip);
      await audit(req, { action: 'auth.login_failed', summary: `Failed sign-in for ${body.email}${user && !user.active ? ' (account disabled)' : ''}` });
      throw new HttpError(401, 'Incorrect email or password');
    }
    failures.reset(req.ip);
    // Password due (never changed by them, or older than PASSWORD_MAX_AGE_DAYS): this sign-in can only change it.
    const mustChangePassword = passwordDue(user.password_changed_at);
    await createSession(req, reply, user.id, mustChangePassword);
    await query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    req.user = { id: user.id, email: body.email, name: user.name, ...roleFlags(user), viewAs: null, realDeveloper: user.is_developer };
    await audit(req, { action: 'auth.login', summary: `${user.name} signed in${mustChangePassword ? ' (password due, asked to change it)' : ''}` });
    return { ok: true, mustChangePassword };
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

  // Developer "View as": preview the portal as a Manager, Tally Employee or Service Provider, or go back
  // to the developer's own view. Only the real developer may switch; it lasts until sign-out.
  app.post('/api/auth/view-as', async (req) => {
    const u = requireUser(req);
    if (!u.realDeveloper) throw new HttpError(403, 'Only the developer can switch views');
    const body = parse(z.object({ view: z.enum(['developer', ...VIEW_AS]) }), req.body);
    const view = body.view === 'developer' ? null : body.view;
    await query('UPDATE sessions SET view_as = $2 WHERE token_hash = $1', [sha256(req.cookies[SESSION_COOKIE] ?? ''), view]);
    await audit(req, { action: 'auth.view_as', summary: `${u.name} switched to the ${VIEW_AS_LABEL[body.view]} view` });
    return { ok: true, view: body.view, home: body.view === 'subcontractor' ? '/admin/service-provider' : '/admin/portal' };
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
    if (await verifyPassword(body.next, row.password_hash)) throw new HttpError(400, 'Your new password must be different from your current password');
    const changed = await one<{ password_changed_at: Date }>(
      'UPDATE users SET password_hash = $2, password_changed_at = now(), updated_at = now() WHERE id = $1 RETURNING password_changed_at',
      [u.id, await hashPassword(body.next)],
    );
    const token = sha256(req.cookies[SESSION_COOKIE] ?? '');
    await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [u.id, token]);
    await query('UPDATE sessions SET must_change_password = false WHERE token_hash = $1', [token]);
    const due = changed ? nextChangeDue(changed.password_changed_at) : null;
    await audit(req, { action: 'user.password_change', summary: `${u.name} changed their password${u.mustChangePassword ? ' (it was due)' : ''}` });
    return { ok: true, nextChangeBy: due?.toISOString() ?? null, message: due ? `You will be asked to change it again in ${maxAgeText()}, on ${longDate(due)}.` : '' };
  });
}
