import { one, query } from '../db.js';

// Personal information each employee fills in in the Employee portal. Only they and the manager see it.

export interface InfoField {
  name: string;
  label: string;
  type?: 'text' | 'tel' | 'email' | 'date' | 'textarea';
  placeholder?: string;
  max?: number;
  span?: boolean;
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
      { name: 'id_number', label: 'ID or passport number', max: 30 },
      { name: 'date_of_birth', label: 'Date of birth', type: 'date' },
    ],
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
const KEY_FIELDS = ['full_names', 'id_number', 'date_of_birth', 'cell', 'address', 'kin_name', 'kin_relationship', 'kin_phone'];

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
  leave_days_left: string | null; // numeric comes back as text
  leave_days_updated_at: Date | null;
  leave_days_updated_by: string;
}

export async function getProfile(userId: string): Promise<Profile | null> {
  return one<Profile>('SELECT * FROM employee_profiles WHERE user_id = $1', [userId]);
}

export async function saveInfo(userId: string, info: Info): Promise<void> {
  await query(
    `INSERT INTO employee_profiles (user_id, info, info_updated_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET info = EXCLUDED.info, info_updated_at = now()`,
    [userId, JSON.stringify(info)],
  );
}

/** The manager sets the leave days an employee has left (null clears it). */
export async function setLeaveDays(userId: string, days: number | null, by: string): Promise<void> {
  await query(
    `INSERT INTO employee_profiles (user_id, leave_days_left, leave_days_updated_at, leave_days_updated_by) VALUES ($1, $2, now(), $3)
     ON CONFLICT (user_id) DO UPDATE SET leave_days_left = EXCLUDED.leave_days_left, leave_days_updated_at = now(), leave_days_updated_by = EXCLUDED.leave_days_updated_by`,
    [userId, days, by],
  );
}

/** "12" or "4.5" */
export const fmtDays = (v: string | number | null) => (v === null || v === undefined ? '' : String(Number(v)));

/** Age in whole years from YYYY-MM-DD. */
export function age(dob: string, today = new Date()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [y, m, d] = dob.split('-').map(Number);
  let a = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) a--;
  return a;
}
