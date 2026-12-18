import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';
import { one, query } from './db.js';
import { randomToken, sha256 } from './lib/crypto.js';
import { HttpError } from './lib/errors.js';
import { CHANGE_PASSWORD_PAGE, allowedWhileDue } from './lib/password-age.js';
import { CARD_IDS, cardLabel, cardsFrom, type CardId } from './managers/rights.js';

export const SESSION_COOKIE = 'tf_session';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  /** The one user who sets the status of suggestions. */
  isDeveloper: boolean;
  /**
   * Manager rights: accept or deny leave and overtime, and the Manager portal (Employees, Leave requests, Overtime requests). The one manager has them, and
   * (for now) so does the developer; see hasManagerRights.
   */
  isManager: boolean;
  /** The one Super Manager: every right, and the only one (with the developer) who sets Manager Portal Rights. */
  isSuperManager: boolean;
  /**
   * The Manager portal cards this person may open (and whose requests, actions and emails they get). Every card for
   * the Super Manager and the developer with manager rights; the ticked cards for a manager; none for anyone else.
   */
  cards: readonly CardId[];
  /** Technicians only reach Site Reports, and only the reports they started. */
  isTechnician: boolean;
  /**
   * Developer "View as" preview: the role the developer is looking at the portal as (the flags above are
   * then that role's), or null for their own view. While set, nothing can be changed (preview only).
   */
  viewAs: ViewAs | null;
  /** The signed-in account really is the developer (true even while viewing as another role). */
  realDeveloper: boolean;
  /** Their password was due when they signed in: they must choose a new one before doing anything else. */
  mustChangePassword?: boolean;
}

export const VIEW_AS = ['manager', 'employee', 'subcontractor'] as const;
export type ViewAs = (typeof VIEW_AS)[number];
export const VIEW_AS_LABEL: Record<ViewAs | 'developer', string> = { developer: 'Developer', manager: 'Manager', employee: 'Tally Employee', subcontractor: 'Service Provider' };

/** The flags a role has, for the developer's View as preview. */
function previewFlags(v: ViewAs): Pick<SessionUser, 'isDeveloper' | 'isManager' | 'isSuperManager' | 'cards' | 'isTechnician'> {
  return { isDeveloper: false, isManager: v === 'manager', isSuperManager: false, cards: v === 'manager' ? CARD_IDS : [], isTechnician: v === 'subcontractor' };
}

export type RoleRow = { is_developer: boolean; is_manager: boolean; is_super_manager: boolean; role: Role; cards_off: string[] | null };

/** The role flags of a signed-in user, from their users row (plus the cards switched off for them). */
export function roleFlags(row: RoleRow): Pick<SessionUser, 'isDeveloper' | 'isManager' | 'isSuperManager' | 'cards' | 'isTechnician'> {
  const tech = row.role === 'technician';
  const all = !tech && (row.is_super_manager || row.is_developer);
  const cards: readonly CardId[] = tech ? [] : all ? CARD_IDS : row.is_manager ? cardsFrom(row.cards_off) : [];
  return { isDeveloper: row.is_developer, isManager: !tech && (all || row.is_manager), isSuperManager: !tech && row.is_super_manager, cards, isTechnician: tech };
}

/** SQL for RoleRow's cards_off, with the users table as u. */
export const CARDS_OFF_SQL = `COALESCE((SELECT array_agg(card) FROM manager_card_off WHERE user_id = u.id), '{}') AS cards_off`;

/** Requests allowed while previewing as another role: signing out, staying signed in, and switching the view. */
const PREVIEW_ALLOWED = new Set(['/api/auth/logout', '/api/auth/ping', '/api/auth/view-as', '/api/auth/password']);
export const PREVIEW_BLOCKED_MSG = 'Preview only. Switch View as back to Developer to make changes.';

export type Role = 'user' | 'technician';

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
    /** The session cookie belonged to a sign-in that ended because it was left idle. */
    sessionIdleExpired: boolean;
  }
}

export async function createSession(req: FastifyRequest, reply: FastifyReply, userId: string, mustChangePassword = false): Promise<void> {
  const token = randomToken();
  const expires = new Date(Date.now() + config.sessionTtlHours * 3600_000);
  await query('INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent, must_change_password) VALUES ($1, $2, $3, $4, $5, $6)', [
    sha256(token), userId, expires, req.ip, String(req.headers['user-agent'] ?? '').slice(0, 300), mustChangePassword,
  ]);
  reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, expires });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** Extra time the server allows past the idle limit, so a "still here" ping in flight is never refused. */
export const IDLE_GRACE_SECONDS = 60;

/** Seconds without activity after which the server stops accepting a session. 0 = never. */
export function idleLimitSeconds(): number {
  return config.sessionIdleMinutes > 0 ? config.sessionIdleMinutes * 60 + IDLE_GRACE_SECONDS : 0;
}

/**
 * Delete sessions that can never be used again (past their expiry, or left idle past the limit). They are
 * otherwise only removed when their cookie comes back, so closed browsers would leave them forever.
 */
export async function pruneSessions(): Promise<number> {
  const limit = idleLimitSeconds();
  const r = await query(
    `DELETE FROM sessions WHERE expires_at <= now() OR ($1::int > 0 AND last_seen_at < now() - make_interval(secs => $1::int))`,
    [limit],
  );
  return r.rowCount ?? 0;
}

type Lookup = { user: SessionUser | null; idleExpired: boolean };

/**
 * Resolve the session cookie to a user. Every use counts as activity (last_seen_at) and slides the
 * overall expiry forward. A session left idle past the limit is deleted and reported as idleExpired.
 */
async function userFromToken(token: string | undefined): Promise<Lookup> {
  if (!token) return { user: null, idleExpired: false };
  const hash = sha256(token);
  const row = await one<RoleRow & { id: string; email: string; name: string; view_as: ViewAs | null; must_change_password: boolean; expires_at: Date; idle_seconds: number }>(
    `SELECT u.id, u.email, u.name, u.is_developer, u.is_manager, u.is_super_manager, u.role, ${CARDS_OFF_SQL}, s.view_as, s.must_change_password, s.expires_at, EXTRACT(EPOCH FROM now() - s.last_seen_at)::float8 AS idle_seconds
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`,
    [hash],
  );
  if (!row) return { user: null, idleExpired: false };
  const limit = idleLimitSeconds();
  if (limit > 0 && row.idle_seconds > limit) {
    await query('DELETE FROM sessions WHERE token_hash = $1', [hash]);
    return { user: null, idleExpired: true };
  }
  const newExpiry = Date.now() + config.sessionTtlHours * 3600_000;
  await query('UPDATE sessions SET last_seen_at = now(), expires_at = GREATEST(expires_at, $2) WHERE token_hash = $1', [hash, new Date(newExpiry)]);
  const base = { id: row.id, email: row.email, name: row.name, realDeveloper: row.is_developer, mustChangePassword: row.must_change_password };
  // Only the developer can preview as another role; a stale value on anyone else's session is ignored.
  if (row.is_developer && row.view_as && (VIEW_AS as readonly string[]).includes(row.view_as)) {
    return { user: { ...base, ...previewFlags(row.view_as), viewAs: row.view_as }, idleExpired: false };
  }
  return { user: { ...base, ...roleFlags(row), viewAs: null }, idleExpired: false };
}

export function registerAuth(app: FastifyInstance): void {
  app.decorateRequest('user', null);
  app.decorateRequest('sessionIdleExpired', false);
  app.addHook('onRequest', async (req, reply) => {
    // Public form pages and assets never need the session lookup.
    if (req.url.startsWith('/admin') || req.url.startsWith('/api/')) {
      const found = await userFromToken(req.cookies[SESSION_COOKIE]);
      req.user = found.user;
      req.sessionIdleExpired = found.idleExpired;
    }
    // Password due (checked at sign-in): only the change-password page until a new one is chosen.
    if (req.user?.mustChangePassword) {
      const p = req.url.split('?')[0];
      if ((p.startsWith('/admin') || p.startsWith('/api/')) && !allowedWhileDue(req.method, p)) {
        if (req.method === 'GET' && p.startsWith('/admin')) return reply.redirect(`${CHANGE_PASSWORD_PAGE}?next=${encodeURIComponent(req.url)}`);
        throw new HttpError(403, 'Your password has expired. Choose a new password first.', ['password']);
      }
    }
    // View as (developer preview): look only. Every change is refused on the server, whatever the page shows.
    if (req.user?.viewAs && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !PREVIEW_ALLOWED.has(req.url.split('?')[0])) {
      throw new HttpError(403, PREVIEW_BLOCKED_MSG);
    }
    // Service providers (technicians): only their own tabs (see TECH_PAGES). Anything else sends them to
    // their Service Provider portal, or is refused for the API. Ownership is checked in each route.
    if (req.user?.isTechnician) {
      const p = req.url.split('?')[0];
      if (p.startsWith('/admin') && !technicianMay(req.method, p)) {
        if (req.method === 'GET') return reply.redirect(TECH_HOME);
        throw new HttpError(403, 'Service Providers can only open their own portal, submissions, callouts and projects.');
      }
      if (p.startsWith('/api/admin/') && !technicianMay(req.method, p)) throw new HttpError(403, 'Service Providers can only open their own portal, submissions, callouts and projects.');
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

/** A service provider's first tab and where they land when a page isn't for them (v0.1.117). */
export const TECH_HOME = '/admin/service-provider';

const TECH_PAGES = [
  /^\/admin\/site-reports\/?$/, /^\/admin\/site-reports\/(new|[0-9a-f-]{36})\/?$/i, /^\/admin\/account\/?$/, /^\/admin\/login\/?$/, /^\/admin\/change-password\/?$/,
  // Service Provider portal: their own personal information and certificates.
  /^\/admin\/(service-provider|subcontractor)(\/profile)?\/?$/, /^\/admin\/certificates\/[0-9a-f-]{36}\/?$/i,
  // Their own passport copies and medicals.
  /^\/admin\/documents\/[0-9a-f-]{36}\/?$/i,
  // Projects they are on (read-only).
  /^\/admin\/my-projects\/?$/, /^\/admin\/projects\/[0-9a-f-]{36}\/?$/i,
  // Callouts they were added to (membership is checked in the callout routes).
  /^\/admin\/callouts\/?$/, /^\/admin\/callouts\/[0-9a-f-]{36}(\/(photos|jobcards)\/[0-9a-f-]{36}(\/pdf)?)?\/?$/i,
  // Settings: appearance and notifications for the callouts they're on (v0.1.119; /admin/notifications redirects there).
  /^\/admin\/settings\/?$/, /^\/admin\/notifications\/?$/,
  // Submissions: only their own, checked in the routes (v0.1.117). Not the review page or the Excel workbook.
  /^\/admin\/submissions\/?$/, /^\/admin\/submissions\/[0-9a-f-]{36}(\/(pdf|document))?\/?$/i,
  // Forms & Links, the same cards as employees (v0.1.117). Form settings stay with the managers.
  /^\/admin\/forms(\/[a-z0-9-]+)?\/?$/,
];
const TECH_API = /^\/api\/admin\/site-reports(\/[0-9a-f-]{36}(\/(files(\/[0-9a-f-]{36})?|submit|pdf))?)?\/?$/i;

/** What a technician may open. Everything else in the backend is for normal users only. */
const TECH_PORTAL_API = /^\/api\/admin\/subcontractor\/(profile|certificates(\/[0-9a-f-]{36})?)\/?$/i;
/** Their own passport copies and medicals (the same API employees use). */
const TECH_OWN_DOCS_API = /^\/api\/admin\/portal\/(passports|medicals)(\/[0-9a-f-]{36})?\/?$/i;
/** Status, updates and messages on callouts they were added to. Visit details and people are for office users. */
const TECH_CALLOUT_API = /^\/api\/admin\/callouts\/[0-9a-f-]{36}\/(status|entries|reminder)\/?$/i;
/** The count on the Callouts tab, notification devices and their callout notification choices (v0.1.115). */
const TECH_PUSH_API = /^\/api\/admin\/(callouts\/badge|push\/(subscribe|unsubscribe|renew|check|test)|tasks\/push\/(unsubscribe|renew|check)|notifications\/callouts)\/?$/i;

export function technicianMay(method: string, path: string): boolean {
  if (path.startsWith('/api/admin/')) return TECH_API.test(path) || TECH_PORTAL_API.test(path) || TECH_OWN_DOCS_API.test(path) || TECH_CALLOUT_API.test(path) || TECH_PUSH_API.test(path);
  return (method === 'GET' || method === 'HEAD') && TECH_PAGES.some((r) => r.test(path));
}

/** Normal users (project managers): everything in the backend. */
export function requireStaff(req: FastifyRequest): SessionUser {
  const u = requireUser(req);
  if (u.isTechnician) throw new HttpError(403, 'Service Providers can only open their own portal, submissions, callouts and projects.');
  return u;
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) {
    if (!req.sessionIdleExpired) throw new HttpError(401, 'Please sign in');
    throw new HttpError(401, `You were signed out after ${idleMinutesText()} without activity. Please sign in again.`, ['idle']);
  }
  return req.user;
}

/** "5 minutes" / "1 minute", for messages about the idle sign-out. */
export function idleMinutesText(): string {
  const n = config.sessionIdleMinutes;
  return `${n} minute${n === 1 ? '' : 's'}`;
}

/** Only the developer may change the status of a suggestion. */
export function requireDeveloper(req: FastifyRequest): SessionUser {
  const u = requireUser(req);
  if (!u.isDeveloper) throw new HttpError(403, 'Only the developer can update the status of a suggestion');
  return u;
}

/** May this person open a Manager portal card (and act on and be emailed about what it holds)? */
export const can = (u: Pick<SessionUser, 'cards' | 'isTechnician'> | null | undefined, card: CardId): boolean => !!u && !u.isTechnician && u.cards.includes(card);

/** For API routes: refuse anyone without the card's right. */
export function requireCard(req: FastifyRequest, card: CardId): SessionUser {
  const u = requireStaff(req);
  if (!can(u, card)) throw new HttpError(403, `You don't have the ${cardLabel(card)} right. The Manager sets this under Manager portal › Manager Portal Rights.`);
  return u;
}

/** Sets Manager Portal Rights: the Super Manager, and the developer while they have manager rights. */
export const canSetRights = (u: SessionUser) => !u.isTechnician && (u.isSuperManager || u.isDeveloper);

/**
 * Adding users and changing their access (roles, passwords, disabling): the developer, the Super Manager and
 * managers with the Users right (Jandre's rule, narrowed by Manager Portal Rights).
 */
export const canManageUsers = (u: SessionUser) => !u.isTechnician && (u.isDeveloper || can(u, 'users'));

export function requireUserAdmin(req: FastifyRequest): SessionUser {
  const u = requireStaff(req);
  if (!canManageUsers(u)) throw new HttpError(403, 'Only the manager or the developer can add users or change their access');
  return u;
}

/** Only the manager may accept or deny leave and overtime. */
export function requireManager(req: FastifyRequest): SessionUser {
  const u = requireStaff(req);
  if (!u.isManager) throw new HttpError(403, 'Only a manager can accept or deny leave and overtime');
  return u;
}

/**
 * Portal Admins, the Manager and the developer reach the Manager portal. The developer always has every right
 * (Jandre, 11 Dec 2026: "the Developer always has super super rights above all").
 */
export function hasManagerRights(u: { is_manager: boolean; is_developer: boolean; is_super_manager?: boolean }): boolean {
  return u.is_manager || !!u.is_super_manager || u.is_developer;
}
