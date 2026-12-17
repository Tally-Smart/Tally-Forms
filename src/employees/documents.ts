import { one, query } from '../db.js';
import { validIsoDate } from '../leave/model.js';

// Employee documents: the employee's CV (they upload it), the employment contract and official warnings
// (the manager adds them), passport copies (for booking flights) and medicals. Employees and service providers upload
// their own passport copies and medicals. Only the person and the manager see them.

export type DocKind = 'cv' | 'contract' | 'warning' | 'passport' | 'medical';

/** The documents a person uploads for themselves, whether employee or service provider. */
export type OwnKind = 'passport' | 'medical';

export const WARNING_LEVELS = {
  verbal: 'Verbal warning',
  written: 'Written warning',
  final: 'Final written warning',
} as const;
export type WarningLevel = keyof typeof WARNING_LEVELS;

/** Employees see their own contract and warnings (read-only). Only the manager adds or removes them. */
export const EMPLOYEE_SEES_OWN = true;

export const MAX_DOC_BYTES = 10 * 1024 * 1024;
export const MAX_DOCS_PER_KIND = 30;

export const DOC_MIMES = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword'];

/** Passport copies: a PDF scan or a photo. */
export const PASSPORT_MIMES = ['application/pdf', 'image/jpeg', 'image/png'];
export const MAX_PASSPORTS = 5;
/** Many countries want a passport valid for 6 months after travel, so it is flagged that far ahead. */
export const PASSPORT_WARN_DAYS = 183;

/** Medicals: a PDF or photo, an optional valid-until date (flagged 30 days ahead, like certificates). */
export const MAX_MEDICALS = 10;
export const MEDICAL_WARN_DAYS = 30;

export const OWN_KINDS: Record<OwnKind, { max: number; warnDays: number; expiryRequired: boolean; one: string; many: string; copy: string }> = {
  passport: { max: MAX_PASSPORTS, warnDays: PASSPORT_WARN_DAYS, expiryRequired: true, one: 'Passport', many: 'Passports', copy: 'passport copy' },
  medical: { max: MAX_MEDICALS, warnDays: MEDICAL_WARN_DAYS, expiryRequired: false, one: 'Medical', many: 'Medicals', copy: 'medical document' },
};

/** What a passport copy really is: PDF, JPEG or PNG. Null for anything else. */
export function sniffPassport(b: Buffer): { mime: string; ext: string } | null {
  if (b.length < 8) return null;
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  return null;
}

/** expired / soon (within `warnDays`) / ok / none */
export function docExpiryState(expires: Date | string | null, today: string, warnDays: number): 'expired' | 'soon' | 'ok' | 'none' {
  if (!expires) return 'none';
  const e = typeof expires === 'string' ? expires.slice(0, 10) : expires.toISOString().slice(0, 10);
  if (e < today) return 'expired';
  const soon = new Date(Date.parse(`${today}T00:00:00Z`) + warnDays * 86_400_000).toISOString().slice(0, 10);
  return e <= soon ? 'soon' : 'ok';
}

/** expired / soon (within about 6 months) / ok / none */
export function passportState(expires: Date | string | null, today: string): 'expired' | 'soon' | 'ok' | 'none' {
  return docExpiryState(expires, today, PASSPORT_WARN_DAYS);
}

/** What the file really is, from its first bytes: PDF or Word. Null for anything else. */
export function sniffDoc(b: Buffer): { mime: string; ext: string } | null {
  if (b.length < 8) return null;
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  // .docx is a zip file with word/ inside.
  if (b[0] === 0x50 && b[1] === 0x4b && b.includes(Buffer.from('word/'))) return { mime: DOC_MIMES[1], ext: 'docx' };
  // .doc (old Word) is an OLE compound file.
  if (b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return { mime: DOC_MIMES[2], ext: 'doc' };
  return null;
}

export function cleanFileName(name: unknown, ext: string): string {
  const n = String(name ?? '').replace(/[\\/\r\n"]/g, '').trim().slice(0, 150) || `document.${ext}`;
  return new RegExp(`\\.${ext}$`, 'i').test(n) ? n : `${n.replace(/\.[a-z0-9]{1,5}$/i, '')}.${ext}`;
}

export interface DocRow {
  id: string;
  user_id: string;
  kind: DocKind;
  title: string;
  level: WarningLevel | null;
  issued_on: Date | null;
  expires_on: string | null;
  details: string;
  file_name: string | null;
  mime: string | null;
  size: number | null;
  added_by: string;
  created_at: Date;
}

const COLS = 'id, user_id, kind, title, level, issued_on, expires_on, details, file_name, mime, size, added_by, created_at';

export async function listDocs(userIds: string[]): Promise<Map<string, DocRow[]>> {
  const rows = (await query<DocRow>(`SELECT ${COLS} FROM employee_documents WHERE user_id = ANY($1::uuid[]) ORDER BY kind, coalesce(issued_on, created_at::date) DESC, created_at DESC`, [userIds])).rows;
  const out = new Map<string, DocRow[]>();
  for (const r of rows) out.set(r.user_id, [...(out.get(r.user_id) ?? []), r]);
  return out;
}

export async function getDoc(id: string): Promise<(DocRow & { bytes: Buffer | null }) | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one(`SELECT ${COLS}, bytes FROM employee_documents WHERE id = $1`, [id]);
}

export async function countDocs(userId: string, kind: DocKind): Promise<number> {
  return (await query<{ n: number }>('SELECT count(*)::int AS n FROM employee_documents WHERE user_id = $1 AND kind = $2', [userId, kind])).rows[0].n;
}

/** Store a CV or contract. A new CV replaces the old one; contracts are kept (e.g. amendments). */
export async function addFileDoc(userId: string, kind: 'cv' | 'contract', title: string, file: { name: string; mime: string; bytes: Buffer }, by: string): Promise<string> {
  if (kind === 'cv') await query(`DELETE FROM employee_documents WHERE user_id = $1 AND kind = 'cv'`, [userId]);
  const r = await query<{ id: string }>(
    `INSERT INTO employee_documents (user_id, kind, title, file_name, mime, size, bytes, added_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [userId, kind, title, file.name, file.mime, file.bytes.length, file.bytes, by],
  );
  return r.rows[0].id;
}

/** Store a passport copy or a medical (a person can keep several, e.g. two nationalities). */
export async function addOwnDoc(userId: string, kind: OwnKind, title: string, expires: string | null, file: { name: string; mime: string; bytes: Buffer }, by: string): Promise<string> {
  const r = await query<{ id: string }>(
    `INSERT INTO employee_documents (user_id, kind, title, expires_on, file_name, mime, size, bytes, added_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [userId, kind, title, expires, file.name, file.mime, file.bytes.length, file.bytes, by],
  );
  return r.rows[0].id;
}

/** Check a new warning. Returns the cleaned values or the problem, as a sentence. */
export function cleanWarning(body: unknown, today: string): { error: string } | { level: WarningLevel; issued_on: string; title: string; details: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const level = String(b.level ?? '');
  if (!(level in WARNING_LEVELS)) return { error: 'Choose the kind of warning' };
  const issued = String(b.issued_on ?? '').trim();
  if (!validIsoDate(issued)) return { error: 'Give the date the warning was issued' };
  if (issued > today) return { error: 'The warning date can’t be in the future' };
  if (issued < '2000-01-01') return { error: 'The warning date looks wrong' };
  const title = String(b.title ?? '').replace(/\s+/g, ' ').trim();
  if (title.length < 3) return { error: 'Say what the warning is for' };
  if (title.length > 200) return { error: 'What it is for is too long (at most 200 characters)' };
  const details = String(b.details ?? '').trim();
  if (details.length > 5000) return { error: 'The details are too long (at most 5000 characters)' };
  return { level: level as WarningLevel, issued_on: issued, title, details };
}

export async function addWarning(userId: string, w: { level: WarningLevel; issued_on: string; title: string; details: string }, by: string): Promise<string> {
  const r = await query<{ id: string }>(
    `INSERT INTO employee_documents (user_id, kind, title, level, issued_on, details, added_by) VALUES ($1, 'warning', $2, $3, $4, $5, $6) RETURNING id`,
    [userId, w.title, w.level, w.issued_on, w.details, by],
  );
  return r.rows[0].id;
}

export async function attachFile(id: string, file: { name: string; mime: string; bytes: Buffer }): Promise<void> {
  await query('UPDATE employee_documents SET file_name = $2, mime = $3, size = $4, bytes = $5 WHERE id = $1', [id, file.name, file.mime, file.bytes.length, file.bytes]);
}

export async function deleteDoc(id: string): Promise<void> {
  await query('DELETE FROM employee_documents WHERE id = $1', [id]);
}
