import { query } from '../db.js';

// Upcoming birthdays for the Employee portal: employees and service providers (technicians) whose date of birth,
// as they entered it in their own portal, falls in the next 30 days. Only the name and day/month are shown:
// never the year or age.

export const BIRTHDAY_DAYS = 30;

export interface Birthday {
  userId: string;
  name: string;
  technician: boolean;
  /** This year's (or next year's) birthday, YYYY-MM-DD. */
  date: string;
  /** 0 = today. */
  inDays: number;
}

const DAY = 86_400_000;
const utc = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** The next birthday on or after today (both YYYY-MM-DD). 29 Feb falls on 28 Feb in other years. */
export function nextBirthday(dob: string, today: string): { date: string; inDays: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  if (!m) return null;
  const month = Number(m[2]), day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const y0 = Number(today.slice(0, 4));
  for (const y of [y0, y0 + 1]) {
    const d = month === 2 && day === 29 && !isLeap(y) ? 28 : day;
    const iso = `${y}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const diff = Math.round((utc(iso) - utc(today)) / DAY);
    if (diff >= 0) return { date: iso, inDays: diff };
  }
  return null;
}

/** Pure part, for tests: who has a birthday within `days` days of today, soonest first. */
export function pickBirthdays(people: { userId: string; name: string; technician: boolean; dob: string }[], today: string, days = BIRTHDAY_DAYS): Birthday[] {
  const out: Birthday[] = [];
  for (const p of people) {
    const n = nextBirthday(p.dob, today);
    if (n && n.inDays <= days) out.push({ userId: p.userId, name: p.name, technician: p.technician, date: n.date, inDays: n.inDays });
  }
  return out.sort((a, b) => a.inDays - b.inDays || a.name.localeCompare(b.name));
}

/** Active employees and technicians with a birthday in the next 30 days. */
export async function upcomingBirthdays(today: string, days = BIRTHDAY_DAYS): Promise<Birthday[]> {
  const rows = (
    await query<{ id: string; name: string; role: string; dob: string }>(
      `SELECT u.id, u.name, u.role, p.info->>'date_of_birth' AS dob
         FROM users u JOIN employee_profiles p ON p.user_id = u.id
        WHERE u.active AND coalesce(p.info->>'date_of_birth', '') <> ''`,
    )
  ).rows;
  return pickBirthdays(rows.map((r) => ({ userId: r.id, name: r.name, technician: r.role === 'technician', dob: r.dob })), today, days);
}

/** "18 Dec" (no year). */
export const dayMonth = (iso: string) => new Date(utc(iso)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** "Fri" */
export const weekday = (iso: string) => new Date(utc(iso)).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });

export const whenText = (n: number) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`);
