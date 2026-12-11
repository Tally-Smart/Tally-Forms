import { one, query } from '../db.js';
import { todaySA } from '../leave/model.js';

// Personal information each employee fills in in the Employee portal. Only they and the manager see it.

export interface InfoField {
  name: string;
  label: string;
  type?: 'text' | 'tel' | 'email' | 'date' | 'textarea';
  placeholder?: string;
  max?: number;
  span?: boolean;
  /** Date fields: show how long ago it was (e.g. length of employment) instead of an age. */
  since?: boolean;
}

export interface InfoSection {
  id: string;
  title: string;
  hint?: string;
  fields: InfoField[];
}

export const SECTIONS: InfoSection[] = [
  {
    id: 'personal',
    title: 'Personal details',
    fields: [
      { name: 'full_names', label: 'Full names', placeholder: 'As on your ID' },
      { name: 'id_number', label: 'ID number', max: 30, placeholder: 'South African ID number' },
      { name: 'passport_number', label: 'Passport number', max: 30, placeholder: 'Leave blank if you have none' },
      { name: 'date_of_birth', label: 'Date of birth', type: 'date' },
    ],
  },
  {
    id: 'employment',
    title: 'Employment',
    fields: [{ name: 'employment_start', label: 'Employment start date', type: 'date', since: true }],
  },
  {
    id: 'contact',
    title: 'Contact information',
    fields: [
      { name: 'cell', label: 'Cell number', type: 'tel', placeholder: 'e.g. 082 123 4567' },
      { name: 'alt_phone', label: 'Other phone number', type: 'tel' },
      { name: 'personal_email', label: 'Personal email', type: 'email' },
      { name: 'address', label: 'Home address', type: 'textarea', span: true, max: 500 },
    ],
  },
  {
    id: 'medical',
    title: 'Medical aid',
    hint: 'Leave blank if you are not on a medical aid.',
    fields: [
      { name: 'medical_aid', label: 'Medical aid', placeholder: 'e.g. Discovery Health' },
      { name: 'medical_plan', label: 'Plan / option' },
      { name: 'medical_number', label: 'Membership number', max: 40 },
      { name: 'medical_main_member', label: 'Main member', placeholder: 'Your name, or who you are a dependant of' },
      { name: 'medical_notes', label: 'Allergies, conditions or medication', placeholder: 'Anything we should know in an emergency', type: 'textarea', span: true, max: 1000 },
    ],
  },
  {
    id: 'kin',
    title: 'Next of kin',
    hint: 'Who we contact in an emergency.',
    fields: [
      { name: 'kin_name', label: 'Name' },
      { name: 'kin_relationship', label: 'Relationship', placeholder: 'e.g. Spouse, parent' },
      { name: 'kin_phone', label: 'Phone number', type: 'tel' },
      { name: 'kin_alt_phone', label: 'Other phone number', type: 'tel' },
      { name: 'kin_address', label: 'Address', type: 'textarea', span: true, max: 500 },
    ],
  },
];

export const FIELDS = SECTIONS.flatMap((s) => s.fields);
/** The fields that make a profile "complete" (everything except optional extras). */
const KEY_FIELDS = ['full_names', 'id_number', 'date_of_birth', 'employment_start', 'cell', 'address', 'kin_name', 'kin_relationship', 'kin_phone'];

export type Info = Record<string, string>;

/** Check what the employee sent. Returns the cleaned values or the first problem, as a sentence. */
export function cleanInfo(body: unknown): { info: Info } | { error: string } {
  const src = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const info: Info = {};
  for (const f of FIELDS) {
    const raw = src[f.name];
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) continue;
    const max = f.max ?? 150;
    if (v.length > max) return { error: `${f.label} is too long (at most ${max} characters)` };
    if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return { error: `${f.label} is not a valid email address` };
    if (f.type === 'tel' && !/^[0-9+()\s-]{9,20}$/.test(v)) return { error: `${f.label} is not a valid phone number` };
    if (f.type === 'date') {
      const d = new Date(`${v}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || !d.toISOString().startsWith(v)) return { error: `${f.label} is not a valid date` };
      if (v < '1900-01-01' || d.getTime() > Date.now()) return { error: `${f.label} must be in the past` };
    }
    info[f.name] = f.type === 'email' ? v.toLowerCase() : v;
  }
  return { info };
}

export function completeness(info: Info): { filled: number; total: number } {
  return { filled: KEY_FIELDS.filter((k) => info[k]).length, total: KEY_FIELDS.length };
}

export interface Profile {
  user_id: string;
  info: Info;
  info_updated_at: Date | null;
  /** Who saved the personal information last: null or the employee's own id = the employee themself; else the manager. */
  info_updated_by: string | null;
  info_updated_by_name: string;
  leave_days_left: string | null; // numeric comes back as text
  leave_days_updated_at: Date | null;
  leave_days_updated_by: string;
  leave_accrual_from: Date | string | null;
}

export async function getProfile(userId: string): Promise<Profile | null> {
  return one<Profile>('SELECT * FROM employee_profiles WHERE user_id = $1', [userId]);
}

/**
 * Save someone's personal information. `by` is who pressed Save: the person themself, or (since v0.1.56) the
 * manager filling it in for them. Whoever saves last wins, so the employee can always correct what the manager typed.
 */
export async function saveInfo(userId: string, info: Info, by: { id: string; name: string }): Promise<void> {
  await query(
    `INSERT INTO employee_profiles (user_id, info, info_updated_at, info_updated_by, info_updated_by_name) VALUES ($1, $2, now(), $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET info = EXCLUDED.info, info_updated_at = now(),
       info_updated_by = EXCLUDED.info_updated_by, info_updated_by_name = EXCLUDED.info_updated_by_name`,
    [userId, JSON.stringify(info), by.id, by.name],
  );
}

/** "Jandre" when the person saved it themself (or before we kept who), otherwise the manager's name. */
export function savedBy(p: { user_id?: string; info_updated_by: string | null; info_updated_by_name: string | null }, ownName: string): { name: string; self: boolean } {
  const self = p.info_updated_by ? p.info_updated_by === p.user_id : !p.info_updated_by_name;
  return { name: self ? ownName : p.info_updated_by_name!, self };
}

/** Days added to every employee's Leave days left each month (Jandre, 11 Dec 2026). */
export const MONTHLY_ACCRUAL = 1.75;

const isoDate = (d: Date | string): string =>
  typeof d === 'string' ? d.slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The k-th monthly date from `from` (k = 0 is `from`), keeping its day of the month; the 31st becomes the 30th, 28th or 29th in shorter months. */
export function accrualDate(from: string, k: number): string {
  const [y, m, d] = from.split('-').map(Number);
  const months = y * 12 + (m - 1) + k;
  const yy = Math.floor(months / 12), mm = (months % 12) + 1;
  const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return `${yy}-${String(mm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** How many monthly top-ups from `from` have happened by `today` (inclusive), and the date of the next one. */
export function accruals(from: string | null, today: string): { count: number; next: string | null } {
  if (!from) return { count: 0, next: null };
  let k = 0;
  while (accrualDate(from, k) <= today) k++;
  return { count: k, next: accrualDate(from, k) };
}

/** The manager sets the leave days an employee has left (null clears it) and the date of the next monthly top-up. */
export async function setLeaveDays(userId: string, days: number | null, accrualFrom: string | null, by: string): Promise<void> {
  await query(
    `INSERT INTO employee_profiles (user_id, leave_days_left, leave_accrual_from, leave_days_updated_at, leave_days_updated_by) VALUES ($1, $2, $3, now(), $4)
     ON CONFLICT (user_id) DO UPDATE SET leave_days_left = EXCLUDED.leave_days_left, leave_accrual_from = EXCLUDED.leave_accrual_from,
       leave_days_updated_at = now(), leave_days_updated_by = EXCLUDED.leave_days_updated_by`,
    [userId, days, days === null ? null : accrualFrom, by],
  );
}

export interface LeaveBalance {
  /** The balance the manager last set, or null when never set. */
  set: number | null;
  setAt: Date | null;
  setBy: string;
  /** Accepted leave (of the counted types) decided after the balance was set. */
  used: number;
  /** Days added by the monthly top-up since the balance was set. */
  accrued: number;
  /** Date of the next monthly top-up (YYYY-MM-DD), or null when none is set. */
  nextAccrual: string | null;
  /** set + accrued - used, or null when no balance is set. */
  left: number | null;
}

/**
 * Leave days left, counted automatically: the manager sets a balance and the date of the next top-up (11 Dec 2026);
 * MONTHLY_ACCRUAL is added on that day every month, and every request of a counted type (BALANCE_TYPES) accepted
 * after the balance was set is taken off (v0.1.30). Setting the balance again starts afresh.
 */
export async function leaveBalances(userIds: string[], types: readonly string[], today = todaySA()): Promise<Map<string, LeaveBalance>> {
  const rows = (
    await query<{ user_id: string; leave_days_left: string | null; leave_accrual_from: Date | null; leave_days_updated_at: Date | null; leave_days_updated_by: string | null; used: string }>(
      `SELECT p.user_id, p.leave_days_left, p.leave_accrual_from, p.leave_days_updated_at, p.leave_days_updated_by,
              coalesce((SELECT sum(l.days - l.balance_offset) FROM leave_requests l
                         WHERE l.user_id = p.user_id AND l.status = 'accepted' AND l.leave_type = ANY($2::text[])
                           AND p.leave_days_updated_at IS NOT NULL AND l.decided_at > p.leave_days_updated_at), 0) AS used
         FROM employee_profiles p WHERE p.user_id = ANY($1::uuid[])`,
      [userIds, types],
    )
  ).rows;
  const out = new Map<string, LeaveBalance>();
  for (const r of rows) {
    const set = r.leave_days_left === null ? null : Number(r.leave_days_left);
    const used = Number(r.used);
    const acc = set === null ? { count: 0, next: null } : accruals(r.leave_accrual_from ? isoDate(r.leave_accrual_from) : null, today);
    const accrued = roundDays(acc.count * MONTHLY_ACCRUAL);
    out.set(r.user_id, {
      set, setAt: r.leave_days_updated_at, setBy: r.leave_days_updated_by ?? '', used, accrued, nextAccrual: acc.next,
      left: set === null ? null : roundDays(set + accrued - used),
    });
  }
  return out;
}

export const NO_BALANCE: LeaveBalance = { set: null, setAt: null, setBy: '', used: 0, accrued: 0, nextAccrual: null, left: null };

/** Rounds to two decimals so 21.75 - 0.5 shows 21.25, never 21.249999. */
export const roundDays = (n: number) => Math.round(n * 100) / 100;

/** "12", "4.5" or "21.75" */
export const fmtDays = (v: string | number | null) => (v === null || v === undefined ? '' : String(roundDays(Number(v))));

/** Length of time since YYYY-MM-DD, e.g. "3 years 2 months", "5 months", "less than a month". */
export function since(start: string, today = new Date()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const [y, m, d] = start.split('-').map(Number);
  let months = (today.getFullYear() - y) * 12 + (today.getMonth() + 1 - m);
  if (today.getDate() < d) months--;
  if (months < 0) return 'starts later';
  const yrs = Math.floor(months / 12), mo = months % 12;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (!yrs && !mo) return 'less than a month';
  return [yrs ? part(yrs, 'year') : '', mo ? part(mo, 'month') : ''].filter(Boolean).join(' ');
}

/** Age in whole years from YYYY-MM-DD. */
export function age(dob: string, today = new Date()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [y, m, d] = dob.split('-').map(Number);
  let a = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) a--;
  return a;
}
