import { cardRecipients, type CardId } from '../managers/rights.js';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { config } from '../config.js';
import { one, query, tx } from '../db.js';
import type { Signature } from '../forms/types.js';
import { cleanSignature } from '../forms/validate.js';
import { esc } from '../lib/html.js';
import { holidaysBetween, type Holiday } from './holidays.js';
import { mailConfigured, sendMail } from '../lib/mailer.js';

// Leave applications: a backend-only form for signed-in staff (not technicians). Each request waits
// in review until the manager (exactly one user, like the developer) accepts or denies it.

export const TYPES = {
  sick: 'Sick',
  vacation: 'Vacation',
  family: 'Family Responsibility',
  unpaid: 'Unpaid',
  other: 'Other',
} as const;
export type LeaveType = keyof typeof TYPES;

export const STATUSES = {
  in_review: 'In review',
  accepted: 'Accepted',
  denied: 'Denied',
  cancelled: 'Cancelled',
} as const;
export type LeaveStatus = keyof typeof STATUSES;

/** Pill colour for each status (classes from admin.css). */
export const STATUS_TONE: Record<LeaveStatus, string> = { in_review: 'wait', accepted: 'ok', denied: 'bad', cancelled: '' };

/** Non-sick leave must be asked for at least this many days before the first day (a warning, not a block). */
export const NOTICE_DAYS = 2;

export const reference = (n: number) => `LV-${String(n).padStart(3, '0')}`;

// ------------------------------------------------------------------ dates

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function validIsoDate(s: string): boolean {
  if (!ISO.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

/** Today in South Africa, as YYYY-MM-DD. */
export function todaySA(now = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
}

export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Working days from start to end, both included: Monday to Friday, less South African public holidays.
 * Also returns the public holidays that fell on a weekday in that range (the ones taken off).
 */
export function workingDays(start: string, end: string): { days: number; holidays: Holiday[] } {
  if (!validIsoDate(start) || !validIsoDate(end) || end < start) return { days: 0, holidays: [] };
  const weekday = (s: string) => { const wd = new Date(`${s}T00:00:00Z`).getUTCDay(); return wd !== 0 && wd !== 6; };
  const holidays = holidaysBetween(start, end).filter((h) => weekday(h.date));
  const off = new Set(holidays.map((h) => h.date));
  let n = 0;
  for (let s = start; s <= end; s = addDays(s, 1)) if (weekday(s) && !off.has(s)) n++;
  return { days: n, holidays };
}

export const workingDaysBetween = (start: string, end: string) => workingDays(start, end).days;

/**
 * How the two dates on a request are read. 'inclusive' (from v0.1.55, Jandre's rule, and before v0.1.30): the
 * start date is the first day of leave and the end date the last day of leave, both counted. 'between'
 * (v0.1.30 to v0.1.54): the last day at work and the day back at work. Migration 029 converted every
 * 'between' request, so it is only kept for reading old data.
 */
export type DateRule = 'inclusive' | 'between';

/** The first and last calendar day off. Null when there is no day in between. */
export function offRange(start: string, end: string, rule: DateRule = 'inclusive'): { from: string; to: string } | null {
  if (!validIsoDate(start) || !validIsoDate(end)) return null;
  const from = rule === 'between' ? addDays(start, 1) : start;
  const to = rule === 'between' ? addDays(end, -1) : end;
  return to < from ? null : { from, to };
}

/** The first and last working day off (weekends and public holidays at either end left out), for showing. */
export function workingSpan(start: string, end: string, rule: DateRule = 'inclusive'): { from: string; to: string } | null {
  const r = offRange(start, end, rule);
  if (!r) return null;
  const off = new Set(holidaysBetween(r.from, r.to).map((h) => h.date));
  const working = (d: string) => { const wd = new Date(`${d}T00:00:00Z`).getUTCDay(); return wd !== 0 && wd !== 6 && !off.has(d); };
  let from = r.from, to = r.to;
  while (from <= to && !working(from)) from = addDays(from, 1);
  while (to >= from && !working(to)) to = addDays(to, -1);
  return from > to ? null : { from, to };
}

/** Working days off for a request's two dates (weekdays, less public holidays), with the holidays skipped. */
export function leaveDays(start: string, end: string, rule: DateRule = 'inclusive'): { days: number; holidays: Holiday[] } {
  const r = offRange(start, end, rule);
  return r ? workingDays(r.from, r.to) : { days: 0, holidays: [] };
}

/** True when non-sick leave's first day of leave is less than 2 days after the day it is asked for. */
export function isShortNotice(type: LeaveType, firstDay: string, today = todaySA()): boolean {
  return type !== 'sick' && firstDay < addDays(today, NOTICE_DAYS);
}

/** Leave types that come off the Leave days left balance. */
export const BALANCE_TYPES: LeaveType[] = ['vacation', 'other'];

/** "Fri 25 Jul 2025" */
export function fmtDay(iso: string | Date): string {
  const s = typeof iso === 'string' ? iso : isoOf(iso);
  return new Date(`${s}T00:00:00Z`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** pg returns DATE columns as local-midnight Date objects; turn them back into YYYY-MM-DD. */
export function isoOf(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ input

export const MAX_RANGE_DAYS = 366;

const leaveFields = {
  leave_type: z.enum(Object.keys(TYPES) as [LeaveType, ...LeaveType[]], { message: 'Choose the type of absence' }),
  start_date: z.string().refine(validIsoDate, 'First day of leave is not a valid date'),
  end_date: z.string().refine(validIsoDate, 'Last day of leave is not a valid date'),
  reason: z.string().trim().max(3000).optional().default(''),
};

function checkLeave(v: { leave_type: LeaveType; start_date: string; end_date: string; reason: string }, ctx: z.RefinementCtx) {
    if (v.leave_type === 'other' && v.reason.length < 3) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Reason for absence is required for Other' });
    if (validIsoDate(v.start_date) && validIsoDate(v.end_date)) {
      if (v.end_date < v.start_date) ctx.addIssue({ code: 'custom', path: ['end_date'], message: 'The last day of leave can\'t be before the first day of leave' });
      else if (addDays(v.start_date, MAX_RANGE_DAYS) <= v.end_date) ctx.addIssue({ code: 'custom', path: ['end_date'], message: 'Leave can be at most a year long' });
      else if (leaveDays(v.start_date, v.end_date).days === 0) ctx.addIssue({ code: 'custom', path: ['end_date'], message: 'Those dates have no working days (only a weekend or public holidays)' });
    }
}

export const newLeaveSchema = z
  .object({ ...leaveFields, signature: z.unknown() })
  .superRefine((v, ctx) => {
    checkLeave(v, ctx);
    const s = cleanSignature(v.signature);
    if (s === 'bad') ctx.addIssue({ code: 'custom', path: ['signature'], message: 'Your signature could not be read. Please sign again.' });
    else if (!s) ctx.addIssue({ code: 'custom', path: ['signature'], message: 'Your signature is required' });
  });

/** The manager corrects a request (no signature: the employee's stays). */
export const managerEditSchema = z
  .object({ ...leaveFields, note: z.string().trim().max(3000).optional().default('') })
  .superRefine(checkLeave);

export const decisionSchema = z.object({
  status: z.enum(['accepted', 'denied'], { message: 'Choose Accepted or Denied' }),
  note: z.string().trim().max(3000).optional().default(''),
});

// ------------------------------------------------------------------ rows

export interface LeaveRow {
  id: string;
  number: number;
  user_id: string | null;
  employee_name: string;
  employee_email: string;
  leave_type: LeaveType;
  start_date: Date;
  end_date: Date;
  /** How start_date and end_date are read; off_start/off_end are the days actually off either way. */
  date_rule: DateRule;
  off_start: Date;
  off_end: Date;
  days: number;
  /** Days already allowed for in the Leave days left balance (pg numeric, so a string). */
  balance_offset: string | number;
  reason: string;
  signature: Signature;
  short_notice: boolean;
  status: LeaveStatus;
  manager_note: string;
  decided_by_name: string;
  decided_at: Date | null;
  /** Manager or Portal Admin who added the request for the employee and signed on their behalf; '' if the employee applied. */
  added_by_name: string;
  created_at: Date;
  updated_at: Date;
}

export interface LeaveEvent {
  at: Date;
  user_name: string;
  status: LeaveStatus;
  note: string;
}

export async function getLeave(id: string): Promise<LeaveRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one<LeaveRow>('SELECT * FROM leave_requests WHERE id = $1', [id]);
}

export async function leaveEvents(id: string): Promise<LeaveEvent[]> {
  return (await query<LeaveEvent>('SELECT at, user_name, status, note FROM leave_events WHERE leave_id = $1 ORDER BY at, id', [id])).rows;
}

/**
 * A new leave request, In review. addedBy: a Manager or Portal Admin adds it for an employee who can't use the
 * portal (Jandre, 17 Dec 2026); they sign on the employee's behalf and History says so. Short notice is not flagged
 * then: the employee may well have told the manager in time.
 */
export async function createLeave(
  input: z.infer<typeof newLeaveSchema>,
  user: { id: string; name: string; email: string },
  addedBy?: { name: string },
): Promise<LeaveRow> {
  const sig = cleanSignature(input.signature) as Signature;
  const days = leaveDays(input.start_date, input.end_date).days;
  const off = workingSpan(input.start_date, input.end_date)!;
  const short = addedBy ? false : isShortNotice(input.leave_type, input.start_date);
  return tx(async (c) => {
    const row = (
      await c.query<LeaveRow>(
        `INSERT INTO leave_requests (user_id, employee_name, employee_email, leave_type, start_date, end_date, date_rule, off_start, off_end, days, reason, signature, short_notice, added_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, 'inclusive', $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
        [user.id, user.name, user.email, input.leave_type, input.start_date, input.end_date, off.from, off.to, days, input.reason, JSON.stringify(sig), short, addedBy?.name ?? ''],
      )
    ).rows[0];
    await c.query(`INSERT INTO leave_events (leave_id, user_name, status, note) VALUES ($1, $2, 'in_review', $3)`, [
      row.id,
      addedBy ? addedBy.name : user.name,
      addedBy ? `${ADDED_NOTE} ${addedBy.name} for ${user.name}, signed on their behalf` : short ? `Applied with less than ${NOTICE_DAYS} days' notice` : 'Applied',
    ]);
    return row;
  });
}

/** How History marks a request a manager added for the employee. */
export const ADDED_NOTE = 'Added by';

/** Employees a manager can add leave for: active portal users (not subcontractors / technicians). */
export async function leaveEmployees(): Promise<{ id: string; name: string; email: string; job_title: string }[]> {
  return (await query<{ id: string; name: string; email: string; job_title: string }>(
    `SELECT id, name, email, job_title FROM users WHERE active AND role = 'user' ORDER BY lower(name)`,
  )).rows;
}

export async function leaveEmployee(id: string): Promise<{ id: string; name: string; email: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one<{ id: string; name: string; email: string }>(`SELECT id, name, email FROM users WHERE id = $1 AND active AND role = 'user'`, [id]);
}

/** Statuses the employee can still edit. An edit always sends the request back to In review. */
export const EDITABLE: LeaveStatus[] = ['in_review', 'accepted', 'denied'];

/** What changed, for the history, e.g. "Last day of leave Fri 8 Jan 2027 → Fri 15 Jan 2027; 13 → 18 working days". */
export function changesText(l: LeaveRow, input: { leave_type: LeaveType; start_date: string; end_date: string; reason: string }, days: number, nothing = 'Signed again, nothing else changed'): string {
  const out: string[] = [];
  if (l.leave_type !== input.leave_type) out.push(`Type ${TYPES[l.leave_type]} → ${TYPES[input.leave_type]}`);
  if (isoOf(l.start_date) !== input.start_date) out.push(`First day of leave ${fmtDay(l.start_date)} → ${fmtDay(input.start_date)}`);
  if (isoOf(l.end_date) !== input.end_date) out.push(`Last day of leave ${fmtDay(l.end_date)} → ${fmtDay(input.end_date)}`);
  if (l.days !== days) out.push(`${l.days} → ${daysText(days)}`);
  if (l.reason !== input.reason) out.push('Reason changed');
  return out.length ? out.join('; ') : nothing;
}

/**
 * The manager corrects an employee's request, e.g. a wrong date (Jandre, 11 Dec 2026). The status stays as it is
 * (an accepted request stays accepted), the days are recounted, History says what changed and the employee is
 * emailed. For accepted leave the Leave days left balance follows the new number of days: if the manager's balance
 * already allowed for the old days (accepted before it was set), the old days go into balance_offset and the
 * request counts again from now, so only the difference comes off.
 */
export async function managerEditLeave(l: LeaveRow, input: z.infer<typeof managerEditSchema>, managerName: string, today = todaySA()): Promise<LeaveRow> {
  const days = leaveDays(input.start_date, input.end_date).days;
  const off = workingSpan(input.start_date, input.end_date)!;
  const short = isoOf(l.start_date) !== input.start_date || l.leave_type !== input.leave_type ? isShortNotice(input.leave_type, input.start_date, today) : l.short_notice;
  const note = `Changed by the manager: ${changesText(l, input, days, 'nothing changed')}.${input.note ? `\n${input.note}` : ''}`;
  return tx(async (c) => {
    const prof = l.user_id ? (await c.query<{ at: Date | null }>('SELECT leave_days_updated_at AS at FROM employee_profiles WHERE user_id = $1', [l.user_id])).rows[0] : undefined;
    const allowedFor = l.status === 'accepted' && days !== l.days && !!prof?.at && !!l.decided_at && l.decided_at <= prof.at;
    const row = (
      await c.query<LeaveRow>(
        `UPDATE leave_requests SET leave_type = $2, start_date = $3, end_date = $4, date_rule = 'inclusive', off_start = $5, off_end = $6, days = $7,
                reason = $8, short_notice = $9,
                balance_offset = CASE WHEN $10 THEN $11 ELSE balance_offset END, decided_at = CASE WHEN $10 THEN now() ELSE decided_at END, updated_at = now()
          WHERE id = $1 AND status <> 'cancelled' RETURNING *`,
        [l.id, input.leave_type, input.start_date, input.end_date, off.from, off.to, days, input.reason, short, allowedFor, l.days],
      )
    ).rows[0];
    if (!row) return l;
    await c.query('INSERT INTO leave_events (leave_id, user_name, status, note) VALUES ($1, $2, $3, $4)', [l.id, managerName, row.status, note]);
    return row;
  });
}

/**
 * The employee changes their own request (Jandre, 11 Dec 2026). Any request that isn't cancelled can be edited;
 * it goes back to In review and the manager must accept it again. While it is back in review, its days don't
 * come off Leave days left. If it was accepted before the manager last set the balance (so the balance already
 * allowed for it), those days are kept in balance_offset and only the difference counts once it is accepted again.
 */
export async function editLeave(l: LeaveRow, input: z.infer<typeof newLeaveSchema>, user: { name: string }, today = todaySA()): Promise<LeaveRow> {
  const sig = cleanSignature(input.signature) as Signature;
  const days = leaveDays(input.start_date, input.end_date).days;
  const off = workingSpan(input.start_date, input.end_date)!;
  // Notice is judged again only when the first day or the type changes, so fixing a typo isn't "short notice".
  const short = isoOf(l.start_date) !== input.start_date || l.leave_type !== input.leave_type ? isShortNotice(input.leave_type, input.start_date, today) : l.short_notice;
  const note = `Changed: ${changesText(l, input, days)}.${l.status === 'in_review' ? '' : ` Was ${STATUSES[l.status].toLowerCase()}; needs a manager's approval again.`}`;
  return tx(async (c) => {
    // Only an accepted request the balance already allowed for gets an offset; one counted after the balance was
    // set keeps its offset (it simply stops counting until it is accepted again).
    const prof = l.user_id ? (await c.query<{ at: Date | null }>('SELECT leave_days_updated_at AS at FROM employee_profiles WHERE user_id = $1', [l.user_id])).rows[0] : undefined;
    const allowedFor = l.status === 'accepted' && !!prof?.at && !!l.decided_at && l.decided_at <= prof.at;
    const row = (
      await c.query<LeaveRow>(
        `UPDATE leave_requests SET leave_type = $2, start_date = $3, end_date = $4, date_rule = 'inclusive', off_start = $5, off_end = $6, days = $7,
                reason = $8, signature = $9, short_notice = $10, status = 'in_review', decided_by_name = '', decided_at = NULL, manager_note = '',
                balance_offset = CASE WHEN $11 THEN $12 ELSE balance_offset END, updated_at = now()
          WHERE id = $1 AND status <> 'cancelled' RETURNING *`,
        [l.id, input.leave_type, input.start_date, input.end_date, off.from, off.to, days, input.reason, JSON.stringify(sig), short, allowedFor, l.days],
      )
    ).rows[0];
    if (!row) return l;
    await c.query(`INSERT INTO leave_events (leave_id, user_name, status, note) VALUES ($1, $2, 'in_review', $3)`, [l.id, user.name, note]);
    return row;
  });
}

/** The manager accepts or denies (and can change a decision later). */
export async function decide(l: LeaveRow, next: z.infer<typeof decisionSchema>, managerName: string): Promise<LeaveRow> {
  return tx(async (c) => {
    const row = (
      await c.query<LeaveRow>(
        `UPDATE leave_requests SET status = $2, manager_note = $3, decided_by_name = $4, decided_at = now(), updated_at = now()
          WHERE id = $1 RETURNING *`,
        [l.id, next.status, next.note, managerName],
      )
    ).rows[0];
    await c.query('INSERT INTO leave_events (leave_id, user_name, status, note) VALUES ($1, $2, $3, $4)', [l.id, managerName, next.status, next.note]);
    return row;
  });
}

/** The employee takes back a request that is still in review. */
export async function cancelLeave(l: LeaveRow, userName: string): Promise<LeaveRow> {
  return tx(async (c) => {
    const row = (await c.query<LeaveRow>(`UPDATE leave_requests SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'in_review' RETURNING *`, [l.id])).rows[0];
    if (row) await c.query(`INSERT INTO leave_events (leave_id, user_name, status, note) VALUES ($1, $2, 'cancelled', 'Cancelled by the employee')`, [l.id, userName]);
    return row ?? l;
  });
}

/**
 * Every request that isn't cancelled is recounted from its first to its last day of leave (both counted,
 * weekdays less public holidays), on every start, as Jandre asked on 11 Dec 2026. A request whose number
 * changes gets a "Days recounted" line in its history. Running it again changes nothing.
 */
export async function recountLeave(log?: (m: string) => void): Promise<number> {
  const rows = (await query<LeaveRow>(`SELECT * FROM leave_requests WHERE status <> 'cancelled'`)).rows;
  let changed = 0;
  for (const r of rows) {
    const start = isoOf(r.start_date), end = isoOf(r.end_date);
    const days = leaveDays(start, end, r.date_rule).days;
    const off = workingSpan(start, end, r.date_rule);
    if (days === 0 || !off) continue;
    const sameDays = days === r.days, sameOff = off.from === isoOf(r.off_start) && off.to === isoOf(r.off_end);
    if (sameDays && sameOff) continue;
    await tx(async (c) => {
      await c.query('UPDATE leave_requests SET days = $2, off_start = $3, off_end = $4, updated_at = now() WHERE id = $1', [r.id, days, off.from, off.to]);
      if (!sameDays)
        await c.query(`INSERT INTO leave_events (leave_id, user_name, status, note) VALUES ($1, 'System', $2, $3)`, [
          r.id, r.status, `Days recounted from the first to the last day of leave: ${r.days} → ${days}`,
        ]);
    });
    if (!sameDays) {
      changed++;
      log?.(`Leave ${reference(r.number)} (${r.employee_name}, ${STATUSES[r.status]}): days recounted ${r.days} -> ${days}`);
    }
  }
  return changed;
}

// ------------------------------------------------------------------ manager role

/** Up to this many managers at once (Jandre, 11 Dec 2026). There is always at least one. */
export const MAX_MANAGERS = 3;

export type Manager = { id: string; name: string; email: string };

/** Add or remove the manager role. Throws a plain Error with a message for the user when the limits are broken. */
export async function setManager(userId: string, on: boolean): Promise<void> {
  await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(7230311)'); // two people adding a manager at once can't make it 4
    const cur = (await c.query<{ id: string }>('SELECT id FROM users WHERE is_manager AND active')).rows.map((r) => r.id);
    if (on && !cur.includes(userId) && cur.length >= MAX_MANAGERS) {
      throw new ManagerLimitError(`There are already ${MAX_MANAGERS} Portal Admins. Remove one first.`);
    }
    // At least one manager, unless there is a Super Manager (who holds every right).
    const hasSuper = (await c.query('SELECT 1 FROM users WHERE is_super_manager AND active')).rowCount;
    if (!on && cur.includes(userId) && cur.length <= 1 && !hasSuper) {
      throw new ManagerLimitError('There must always be at least one Portal Admin. Add another Portal Admin first.');
    }
    if (on && (await c.query('SELECT 1 FROM users WHERE id = $1 AND is_super_manager', [userId])).rowCount) {
      throw new ManagerLimitError('This user is the Manager, who already has every right.');
    }
    await c.query('UPDATE users SET is_manager = $2, updated_at = now() WHERE id = $1', [userId, on]);
    // A new Portal Admin starts with every card ticked; one who steps down loses their ticks.
    await c.query('DELETE FROM manager_card_off WHERE user_id = $1', [userId]);
  });
}

export class ManagerLimitError extends Error {}

/** If nobody is a manager yet, give the role to MANAGER_EMAIL's account (when it exists). */
export async function ensureManager(log?: (m: string) => void): Promise<void> {
  if (await one('SELECT 1 FROM users WHERE is_manager OR is_super_manager')) return;
  const email = config.managerEmail;
  if (!email) return;
  const u = await one<{ id: string; name: string }>(`SELECT id, name FROM users WHERE email = $1 AND active AND role = 'user'`, [email]);
  if (!u) {
    log?.(`No manager yet: no active user with MANAGER_EMAIL ${email}.`);
    return;
  }
  await setManager(u.id, true);
  await query(`INSERT INTO audit_log (user_name, action, summary) VALUES ('System', 'user.manager', $1)`, [`Made ${u.name} (${email}) a manager`]);
  log?.(`${u.name} (${email}) is a manager.`);
}

/**
 * All active managers (up to 3), by name. With a card: the people who hold that card's right, i.e. the Super
 * Manager first and then the managers ticked for it (Manager Portal Rights). If nobody holds it, every manager
 * and the Super Manager, so a request is never left without someone to decide it.
 */
export async function listManagers(card?: CardId): Promise<Manager[]> {
  if (!card) return (await query<Manager>('SELECT id, name, email FROM users WHERE is_manager AND active ORDER BY name')).rows;
  const all = (
    await query<Manager & { off: boolean }>(
      `SELECT u.id, u.name, u.email, EXISTS (SELECT 1 FROM manager_card_off o WHERE o.user_id = u.id AND o.card = $1) AND NOT u.is_super_manager AS off
         FROM users u WHERE (u.is_manager OR u.is_super_manager) AND u.active AND u.role = 'user' ORDER BY u.is_super_manager DESC, u.name`,
      [card],
    )
  ).rows;
  const holders = all.filter((m) => !m.off);
  return (holders.length ? holders : all).map(({ id, name, email }) => ({ id, name, email }));
}

/** "Cobus", "Cobus and Jandre", "Anna, Cobus and Jandre"; the fallback when there are none. */
export function joinNames(names: string[], fallback = 'the manager'): string {
  if (!names.length) return fallback;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "Cobus Van Rooyen (manager)", "Cobus Van Rooyen and Jandre Herbst (managers)", or "the manager". */
export function managersLabel(list: Pick<Manager, 'name'>[], fallback = 'the manager'): string {
  if (!list.length) return fallback;
  return `${joinNames(list.map((m) => m.name))} (${list.length === 1 ? 'manager' : 'managers'})`;
}

/**
 * Who gets a card's emails (new requests, edits and cancellations): only the users the Manager listed for that card
 * under Manager Portal Rights. Nobody by default, not even the Manager (Jandre, 11 Dec 2026).
 */
export async function managerEmails(card: CardId): Promise<string[]> {
  return [...new Set(((await cardRecipients()).get(card) ?? []).map((r) => r.email).filter(Boolean))];
}

// ------------------------------------------------------------------ emails

export const typeLabel = (l: Pick<LeaveRow, 'leave_type'>) => TYPES[l.leave_type];
/** The first to the last day of leave, e.g. "Mon 21 Dec 2026 to Fri 8 Jan 2027". */
export const datesText = (l: Pick<LeaveRow, 'start_date' | 'end_date' | 'off_start' | 'off_end' | 'date_rule'>) => {
  const [a, b] = l.date_rule === 'between' ? [l.off_start, l.off_end] : [l.start_date, l.end_date];
  return isoOf(a) === isoOf(b) ? fmtDay(a) : `${fmtDay(a)} to ${fmtDay(b)}`;
};
export const daysText = (n: number) => `${n} working day${n === 1 ? '' : 's'}`;

export type LeaveMailKind = 'new' | 'edited' | 'manager_edited' | 'decided' | 'cancelled';

/** The email for each step. Exported for tests. */
export function leaveMail(l: LeaveRow, kind: LeaveMailKind, link: string, changes = '') {
  const ref = reference(l.number);
  const first = (s: string) => s.split(/\s+/)[0] || 'there';
  const head =
    kind === 'new'
      ? { subject: `Leave request ${ref} – ${l.employee_name}, ${typeLabel(l)}`, title: 'Leave request', hi: 'Hi', intro: l.added_by_name ? `${l.added_by_name} added this leave request for ${l.employee_name}. Please accept or deny it in Tally Smart Portal.` : `${l.employee_name} has applied for leave. Please accept or deny it in Tally Smart Portal.` }
      : kind === 'manager_edited'
        ? { subject: `Your leave request ${ref} was corrected`, title: 'Leave corrected', hi: `Hi ${first(l.employee_name)}`, intro: `${l.decided_by_name && l.status !== 'in_review' ? l.decided_by_name : 'The manager'} corrected your leave request. The details below are now on record${l.status === 'in_review' ? '; it is still waiting for a decision' : ` and it is still ${STATUSES[l.status].toLowerCase()}`}.` }
      : kind === 'edited'
        ? { subject: `Leave request ${ref} changed – ${l.employee_name}, ${typeLabel(l)}`, title: 'Leave request changed', hi: 'Hi', intro: `${l.employee_name} changed this leave request, so it is back in review. Please accept or deny it again in Tally Smart Portal.` }
      : kind === 'cancelled'
        ? { subject: `Leave request ${ref} cancelled – ${l.employee_name}`, title: 'Leave cancelled', hi: 'Hi', intro: `${l.employee_name} cancelled this leave request. Nothing more is needed.` }
        : {
            subject: `Your leave request ${ref} was ${l.status === 'accepted' ? 'accepted' : 'denied'}`,
            title: `Leave ${l.status === 'accepted' ? 'accepted' : 'denied'}`,
            hi: `Hi ${first(l.employee_name)}`,
            intro: `${l.decided_by_name || 'The manager'} has ${l.status === 'accepted' ? 'accepted' : 'denied'} your leave request.`,
          };
  const lines: [string, string][] = [
    ['Reference', ref],
    ['Employee', l.employee_name],
    ['Type', typeLabel(l)],
    ['First day of leave', fmtDay(l.date_rule === 'between' ? l.off_start : l.start_date)],
    ['Last day of leave', fmtDay(l.date_rule === 'between' ? l.off_end : l.end_date)],
    ['Days', daysText(l.days)],
  ];
  if (l.reason) lines.push(['Reason', l.reason]);
  if ((kind === 'new' || kind === 'edited') && l.short_notice) lines.push(['Notice', `Less than ${NOTICE_DAYS} days' notice`]);
  if (kind === 'decided' && l.manager_note) lines.push(['Manager note', l.manager_note]);
  if (changes) lines.push(['What changed', changes]);
  const text = `${head.hi},\n\n${head.intro}\n\n${lines.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nOpen it: ${link}\n\nTally Smart Portal\n`;
  const colour = kind === 'decided' ? (l.status === 'accepted' ? '#15803D' : '#B91C1C') : '#D60000';
  const htmlBody = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#18181B;max-width:600px">
    <div style="background:#1E1E21;color:#fff;padding:14px 18px;border-bottom:5px solid ${colour}">
      <div style="color:#FF1A1A;font-size:11px;letter-spacing:4px;font-weight:bold">TALLY SOLUTIONS</div>
      <div style="font-size:20px;font-weight:bold;text-transform:uppercase">${esc(head.title)}</div>
      <div style="color:#A1A1AA;font-size:12px">NO. ${esc(ref)}</div></div>
    <p>${esc(head.hi)},</p>
    <p>${esc(head.intro)}</p>
    <table style="border-collapse:collapse">${lines
      .map(([k, v]) => `<tr><td style="padding:3px 14px 3px 0;color:#6B6B74;font-size:12px;text-transform:uppercase;vertical-align:top">${esc(k)}</td><td style="padding:3px 0;font-weight:bold;white-space:pre-wrap">${esc(v)}</td></tr>`)
      .join('')}</table>
    <p><a href="${esc(link)}" style="display:inline-block;background:#D60000;color:#fff;text-decoration:none;font-weight:bold;padding:10px 16px;border-radius:6px">Open ${esc(ref)}</a></p>
    <p style="color:#6B6B74;font-size:12px">Tally Smart Portal</p></div>`;
  return { subject: head.subject, text, html: htmlBody };
}

/** Send a leave email. Returns sent / failed / not_configured / no_address. Never throws. */
export async function emailLeave(l: LeaveRow, kind: LeaveMailKind, pdf: { name: string; bytes: Buffer } | null, log: (e: unknown, m: string) => void, changes = ''): Promise<string> {
  const to = kind === 'decided' || kind === 'manager_edited' ? [l.employee_email].filter(Boolean) : await managerEmails('leave');
  if (!to.length) return 'no_address';
  if (!mailConfigured()) return 'not_configured';
  try {
    const m = leaveMail(l, kind, `${config.publicUrl}/admin/leave/${l.id}`, changes);
    await sendMail({ to, ...m, attachments: pdf ? [{ filename: pdf.name, content: pdf.bytes, contentType: 'application/pdf' }] : undefined });
    return 'sent';
  } catch (e) {
    log(e, `Leave email (${kind}) for ${reference(l.number)} failed`);
    return 'failed';
  }
}

// ------------------------------------------------------------------ Excel report

export const LEAVE_EXCEL_NAME = 'Tally Smart Portal - Leave.xlsx';

export async function leaveWorkbook(): Promise<ExcelJS.Workbook> {
  const rows = (await query<LeaveRow>('SELECT * FROM leave_requests ORDER BY off_start, number')).rows;
  const sa = (d: Date) => new Date(d.getTime() + 2 * 3600_000); // Excel has no time zones: South African time
  const day = (d: Date) => new Date(`${isoOf(d)}T00:00:00Z`);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tally Smart Portal';
  wb.created = new Date();
  const styleHead = (ws: ExcelJS.Worksheet) => {
    const head = ws.getRow(1);
    head.height = 22;
    head.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E1E21' } };
      cell.alignment = { vertical: 'middle', wrapText: true };
      cell.border = { bottom: { style: 'medium', color: { argb: 'FFD60000' } } };
    });
  };

  // Summary: accepted working days per employee per year, by type.
  const sum = wb.addWorksheet('Summary', { views: [{ state: 'frozen', ySplit: 1 }] });
  const types = Object.keys(TYPES) as LeaveType[];
  sum.columns = [
    { header: 'Employee', width: 24 },
    { header: 'Year', width: 8 },
    ...types.map((t) => ({ header: `${TYPES[t]} (days)`, width: 14 })),
    { header: 'Total accepted (days)', width: 14 },
    { header: 'In review (days)', width: 12 },
  ];
  const by = new Map<string, { name: string; year: number; days: Record<LeaveType, number>; review: number }>();
  for (const r of rows) {
    if (r.status !== 'accepted' && r.status !== 'in_review') continue;
    const year = Number(isoOf(r.off_start).slice(0, 4));
    const key = `${r.employee_name.toLowerCase()}|${year}`;
    const e = by.get(key) ?? { name: r.employee_name, year, days: { sick: 0, vacation: 0, family: 0, unpaid: 0, other: 0 }, review: 0 };
    if (r.status === 'accepted') e.days[r.leave_type] += r.days;
    else e.review += r.days;
    by.set(key, e);
  }
  for (const e of [...by.values()].sort((a, b) => b.year - a.year || a.name.localeCompare(b.name))) {
    const total = types.reduce((n, t) => n + e.days[t], 0);
    const row = sum.addRow([e.name, e.year, ...types.map((t) => e.days[t]), total, e.review]);
    row.getCell(types.length + 3).font = { bold: true };
  }
  styleHead(sum);
  sum.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sum.columns.length } };

  // Every request.
  const ws = wb.addWorksheet('Requests', { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
  ws.columns = [
    { header: 'Reference', width: 11 },
    { header: 'Link', width: 8 },
    { header: 'Employee', width: 22 },
    { header: 'Type', width: 20 },
    { header: 'First day of leave', width: 12 },
    { header: 'Last day of leave', width: 12 },
    { header: 'Days', width: 7 },
    { header: 'Reason', width: 40 },
    { header: 'Applied', width: 17 },
    { header: 'Short notice', width: 10 },
    { header: 'Status', width: 12 },
    { header: 'Decided by', width: 18 },
    { header: 'Decided', width: 17 },
    { header: 'Manager note', width: 40 },
  ];
  const fill: Record<LeaveStatus, string> = { in_review: 'FFE0F2FE', accepted: 'FFDCFCE7', denied: 'FFFEE2E2', cancelled: 'FFE4E4E7' };
  for (const r of [...rows].sort((a, b) => b.number - a.number)) {
    const row = ws.addRow([
      reference(r.number),
      { text: 'Open', hyperlink: `${config.publicUrl}/admin/leave/${r.id}` },
      r.employee_name,
      TYPES[r.leave_type],
      day(r.date_rule === 'between' ? r.off_start : r.start_date),
      day(r.date_rule === 'between' ? r.off_end : r.end_date),
      r.days,
      r.reason,
      sa(r.created_at),
      r.short_notice ? 'Yes' : '',
      STATUSES[r.status],
      r.decided_by_name,
      r.decided_at ? sa(r.decided_at) : '',
      r.manager_note,
    ]);
    row.alignment = { vertical: 'top', wrapText: true };
    row.getCell(2).font = { color: { argb: 'FFD60000' }, underline: true };
    row.getCell(11).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill[r.status] } };
    row.getCell(11).font = { bold: true };
  }
  for (const c of [5, 6]) ws.getColumn(c).numFmt = 'yyyy-mm-dd';
  ws.getColumn(9).numFmt = 'yyyy-mm-dd hh:mm';
  ws.getColumn(13).numFmt = 'yyyy-mm-dd hh:mm';
  styleHead(ws);
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  return wb;
}
