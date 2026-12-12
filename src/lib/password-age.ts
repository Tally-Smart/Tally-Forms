import { config } from '../config.js';

// Password expiry (Jandre, 12 Dec 2026): every user must choose a new password at their next sign-in, and again
// every 30 days. The check is made when they sign in, so a sign-in that is already open is never cut off.

/** Page where a user whose password is due chooses a new one. */
export const CHANGE_PASSWORD_PAGE = '/admin/change-password';

/** Requests a user whose password is due may still make: the change itself, staying signed in and signing out. */
export const ALLOWED_WHILE_DUE = new Set(['/api/auth/password', '/api/auth/logout', '/api/auth/ping']);
const PAGES_WHILE_DUE = new Set([CHANGE_PASSWORD_PAGE, '/admin/login']);

/** May this request go ahead while the user still has to change their password? */
export function allowedWhileDue(method: string, path: string): boolean {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (ALLOWED_WHILE_DUE.has(p)) return true;
  return (method === 'GET' || method === 'HEAD') && PAGES_WHILE_DUE.has(p);
}

/** Is a password last changed at this time due for a change now? Never changed (null) = due. */
export function passwordDue(changedAt: Date | null, now = new Date(), maxAgeDays = config.passwordMaxAgeDays): boolean {
  if (maxAgeDays <= 0) return false;
  if (!changedAt) return true;
  return now.getTime() - changedAt.getTime() >= maxAgeDays * 86_400_000;
}

/** When a password changed at this time has to be changed again (null when expiry is off). */
export function nextChangeDue(changedAt: Date, maxAgeDays = config.passwordMaxAgeDays): Date | null {
  return maxAgeDays > 0 ? new Date(changedAt.getTime() + maxAgeDays * 86_400_000) : null;
}

/** "11 January 2027", in South African time. */
export const longDate = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg' });

/** "30 days". */
export const maxAgeText = (n = config.passwordMaxAgeDays) => `${n} day${n === 1 ? '' : 's'}`;
