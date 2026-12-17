import { DEFAULT_COMPANY } from '../companies.js';
import { z } from 'zod';
import { one, query, tx, type Queryable } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { callout } from '../forms/callout.js';
import { normalizeSubmission, searchText } from '../forms/validate.js';
import type { FormData } from '../forms/types.js';
import { nextReference, withUniqueRetry, ensurePdf, getSubmission, refreshExcel } from '../lib/submissions.js';
import { imageInfo } from '../site-report/image.js';

// Callouts: a client logs a service ticket from the public link. It is saved as a normal
// submission (reference, PDF, Excel) and gets a Tasks-style status: New -> Acknowledged -> Scheduled -> In progress -> Completed.
// No emails at all, to the client or the team (Jandre, 2026-12-14). Visit details and internal notes are optional.

export const STATUSES = {
  new: 'New',
  acknowledged: 'Acknowledged',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  completed: 'Completed',
} as const;
export type Status = keyof typeof STATUSES;
export const STATUS_KEYS = Object.keys(STATUSES) as Status[];
/** The status buttons on a callout. New is only the starting state. */
export const BUTTON_STATUSES: Status[] = ['acknowledged', 'scheduled', 'in_progress', 'completed'];
export const OPEN_STATUSES: Status[] = ['new', 'acknowledged', 'scheduled', 'in_progress'];

/** Pill colour for each status (classes from admin.css). */
export const STATUS_TONE: Record<Status, string> = {
  new: 'new',
  acknowledged: 'wait',
  scheduled: 'sched',
  in_progress: 'warn',
  completed: 'ok',
};

export const MAX_PHOTOS = 6;
export const MAX_PHOTO_BYTES = 4_000_000;

export interface Photo {
  name: string;
  mime: string;
  width: number;
  height: number;
  bytes: Buffer;
}

/** Read a photo sent as a data: URL. Only real JPEG, PNG and WebP pictures are kept. */
export function decodePhoto(name: string, dataUrl: unknown): Photo | string {
  const label = String(name || 'Photo').slice(0, 80);
  const m = typeof dataUrl === 'string' ? /^data:[\w/+.-]+;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl) : null;
  if (!m) return `${label} is not a picture`;
  const bytes = Buffer.from(m[1], 'base64');
  if (bytes.length > MAX_PHOTO_BYTES) return `${label} is too large (at most ${MAX_PHOTO_BYTES / 1_000_000} MB)`;
  const info = imageInfo(bytes);
  if (!info) return `${label} is not a JPEG, PNG or WebP picture`;
  return { name: label.replace(/[^\w .()-]/g, '_') || 'Photo', mime: info.mime, width: info.width, height: info.height, bytes };
}

/** Check a public callout: the form fields and up to MAX_PHOTOS photos. */
export function cleanCallout(input: unknown, photosIn: unknown): { data: FormData; photos: Photo[]; errors: string[] } {
  const { data, errors } = normalizeSubmission(callout, input);
  const photos: Photo[] = [];
  const list = Array.isArray(photosIn) ? photosIn : [];
  if (list.length > MAX_PHOTOS) errors.push(`No more than ${MAX_PHOTOS} photos`);
  for (const [i, p] of list.slice(0, MAX_PHOTOS).entries()) {
    const o = p && typeof p === 'object' ? (p as Record<string, unknown>) : {};
    const r = decodePhoto(typeof o.name === 'string' && o.name ? o.name : `Photo ${i + 1}`, o.data);
    if (typeof r === 'string') errors.push(r);
    else photos.push(r);
  }
  data.photo_count = String(photos.length);
  return { data, photos, errors };
}

export interface CalloutRow {
  submission_id: string;
  status: Status;
  scheduled_date: string | null; // 'YYYY-MM-DD'
  scheduled_time: string;
  technician: string;
  updated_at: Date;
  status_changed_at: Date;
}

const CALLOUT_COLS = `submission_id, status, to_char(scheduled_date, 'YYYY-MM-DD') AS scheduled_date, scheduled_time, technician, updated_at, status_changed_at`;

export async function getCallout(submissionId: string): Promise<CalloutRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) return null;
  return one<CalloutRow>(`SELECT ${CALLOUT_COLS} FROM callouts WHERE submission_id = $1`, [submissionId]);
}

/** Save a new callout: submission, photos, tracker row and its first history line, all at once. */
export async function createCallout(data: FormData, photos: Photo[], meta: { ip: string; userAgent: string }, company = DEFAULT_COMPANY): Promise<{ id: string; reference: string }> {
  return withUniqueRetry((attempt) =>
    tx(async (c) => {
      const reference = await nextReference(callout, data, c, attempt);
      const row = (
        await c.query<{ id: string }>(
          `INSERT INTO submissions (form_slug, reference, data, search_text, ip, user_agent, status, email_status, company)
           VALUES ($1, $2, $3, $4, $5, $6, 'final', 'pending', $7) RETURNING id` /* 'pending' until the PDF is made; then 'off' */,
          [callout.slug, reference, JSON.stringify(data), searchText(callout, data, reference), meta.ip, meta.userAgent.slice(0, 300), company],
        )
      ).rows[0];
      for (const [i, p] of photos.entries()) {
        await c.query(
          `INSERT INTO submission_files (submission_id, kind, position, name, mime, width, height, bytes) VALUES ($1, 'photo', $2, $3, $4, $5, $6, $7)`,
          [row.id, i + 1, p.name, p.mime, p.width, p.height, p.bytes],
        );
      }
      await c.query('INSERT INTO callouts (submission_id) VALUES ($1)', [row.id]);
      await c.query(`INSERT INTO callout_events (submission_id, user_name, status, note) VALUES ($1, $2, 'new', 'Callout logged')`, [
        row.id, String(data.contact_name ?? 'Client').slice(0, 120),
      ]);
      return { id: row.id, reference };
    }),
  );
}

/** After a callout is saved: PDF and Excel. Callouts send no emails at all (Jandre, 2026-12-14). Never throws. */
export async function processCallout(id: string): Promise<void> {
  const sub = await getSubmission(id);
  if (!sub) return;
  await ensurePdf(sub).catch((e) => console.error(`PDF for ${sub.reference} failed (it will be made again when opened)`, e));
  await query(`UPDATE submissions SET email_status = 'off' WHERE id = $1`, [id]).catch((e) => console.error('Could not mark callout as not emailed', e));
  await refreshExcel().catch((e) => console.error('Excel refresh failed', e));
}

export const statusSchema = z.object({
  status: z.enum(BUTTON_STATUSES as [Status, ...Status[]], { message: 'Choose a status' }),
});

export const detailsSchema = z.object({
  scheduled_date: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/, 'must be a date').optional().default(''),
  scheduled_time: z.string().trim().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/, 'must be a time like 09:30').optional().default(''),
  technician: z.string().trim().max(120).optional().default(''),
});
export type DetailsInput = z.infer<typeof detailsSchema>;

export const entrySchema = z.object({
  kind: z.enum(['update', 'message']),
  body: z.string().trim().min(1, 'Write something first').max(5000, 'Keep it under 5000 characters'),
});
export const memberSchema = z.object({ user_id: z.string().trim().regex(/^[0-9a-f-]{36}$/i, 'Choose a person') });

export interface Me {
  id: string;
  name: string;
}

/** One line on a callout: a status change, a progress update, a discussion message or an event (people, visit details). */
export interface CalloutEntry {
  id: string;
  at: Date;
  kind: 'status' | 'update' | 'message' | 'event';
  author_id: string | null;
  user_name: string;
  status: string;
  note: string;
  client_message: string;
  client_email: string;
}

export async function entries(subId: string): Promise<CalloutEntry[]> {
  return (
    await query<CalloutEntry>(
      'SELECT id::text, at, kind, author_id, user_name, status, note, client_message, client_email FROM callout_events WHERE submission_id = $1 ORDER BY at, id',
      [subId],
    )
  ).rows;
}

async function addEvent(subId: string, me: Me, kind: CalloutEntry['kind'], status: string, note: string, db?: Queryable) {
  await query('INSERT INTO callout_events (submission_id, author_id, user_name, kind, status, note) VALUES ($1, $2, $3, $4, $5, $6)', [subId, me.id, me.name, kind, status, note], db);
  await query('UPDATE callouts SET updated_at = now() WHERE submission_id = $1', [subId], db);
}

/** Set the status (one tap, like Tasks) and record it in the history. Returns null when it was already that status. */
export async function setStatus(subId: string, before: CalloutRow, status: Status, me: Me): Promise<CalloutRow | null> {
  if (before.status === status) return null;
  return tx(async (c) => {
    const row = (
      await c.query<CalloutRow>(`UPDATE callouts SET status = $2, status_changed_at = now() WHERE submission_id = $1 RETURNING ${CALLOUT_COLS}`, [subId, status])
    ).rows[0];
    await addEvent(subId, me, 'status', status, '', c);
    return row;
  });
}

/** A progress update or a discussion message. */
export async function addEntry(subId: string, before: CalloutRow, me: Me, kind: 'update' | 'message', body: string): Promise<void> {
  await addEvent(subId, me, kind, before.status, body);
}

/** What changed in the visit details, in words, for the history and the audit log. */
export function detailChanges(before: Pick<CalloutRow, 'scheduled_date' | 'scheduled_time' | 'technician'>, next: DetailsInput): string[] {
  const out: string[] = [];
  if ((before.scheduled_date ?? '') !== next.scheduled_date || (next.scheduled_date && before.scheduled_time !== next.scheduled_time)) {
    out.push(next.scheduled_date ? `Visit set for ${fmtSchedule(next)}` : 'Visit date removed');
  }
  if (before.technician !== next.technician) out.push(next.technician ? `Technician: ${next.technician}` : 'Technician removed');
  return out;
}

/** Save the optional visit details. Returns what changed (empty: nothing saved). */
export async function saveDetails(subId: string, before: CalloutRow, next: DetailsInput, me: Me): Promise<string[]> {
  const changes = detailChanges(before, next);
  if (!changes.length) return changes;
  await tx(async (c) => {
    await c.query(`UPDATE callouts SET scheduled_date = $2, scheduled_time = $3, technician = $4 WHERE submission_id = $1`, [
      subId, next.scheduled_date || null, next.scheduled_date ? next.scheduled_time : '', next.technician,
    ]);
    await addEvent(subId, me, 'event', before.status, `${me.name}: ${changes.join(', ')}`, c);
  });
  return changes;
}

// ------------------------------------------------------------------ people on a callout

export interface Member {
  user_id: string;
  name: string;
  technician: boolean;
  added_by: string;
  added_at: Date;
}

export async function members(subId: string): Promise<Member[]> {
  return (
    await query<Member>(
      `SELECT m.user_id, u.name, u.role = 'technician' AS technician, m.added_by, m.added_at
         FROM callout_members m JOIN users u ON u.id = m.user_id WHERE m.submission_id = $1 ORDER BY m.added_at`,
      [subId],
    )
  ).rows;
}

/** Everyone who can be added: active office users and subcontractors. */
export async function people(): Promise<{ id: string; name: string; technician: boolean }[]> {
  return (await query<{ id: string; name: string; technician: boolean }>(`SELECT id, name, role = 'technician' AS technician FROM users WHERE active ORDER BY role = 'technician', lower(name)`)).rows;
}

/** Subcontractors only see callouts they were added to. */
export async function isMember(subId: string, userId: string): Promise<boolean> {
  return !!(await one('SELECT 1 FROM callout_members WHERE submission_id = $1 AND user_id = $2', [subId, userId]));
}

export async function addMember(subId: string, before: CalloutRow, userId: string, me: Me): Promise<string> {
  return tx(async (c) => {
    const u = await one<{ name: string; technician: boolean }>(`SELECT name, role = 'technician' AS technician FROM users WHERE id = $1 AND active`, [userId], c);
    if (!u) throw new HttpError(400, 'That person can’t be added (not an active user)');
    const r = await c.query('INSERT INTO callout_members (submission_id, user_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [subId, userId, me.name]);
    if (!r.rowCount) throw new HttpError(400, `${u.name} is already on this callout`);
    await addEvent(subId, me, 'event', before.status, `${me.name} added ${u.name}${u.technician ? ' (subcontractor)' : ''}`, c);
    return u.name;
  });
}

export async function removeMember(subId: string, before: CalloutRow, userId: string, me: Me): Promise<string | null> {
  return tx(async (c) => {
    const u = await one<{ name: string }>(
      `DELETE FROM callout_members m USING users u WHERE m.submission_id = $1 AND m.user_id = $2 AND u.id = m.user_id RETURNING u.name`,
      [subId, userId], c,
    );
    if (u) await addEvent(subId, me, 'event', before.status, `${me.name} removed ${u.name}`, c);
    return u?.name ?? null;
  });
}

export function fmtSchedule(row: Pick<CalloutRow, 'scheduled_date' | 'scheduled_time'>): string {
  if (!row.scheduled_date) return '';
  const day = new Date(`${row.scheduled_date}T00:00:00Z`).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return row.scheduled_time ? `${day} at ${row.scheduled_time}` : day;
}

// ------------------------------------------------------------------ "new for me": the count on the Callouts tab

/**
 * SQL (for a callout `s`, signed-in person $N): something happened on it, by someone else, since this person
 * last opened it. A brand-new callout counts (its "Callout logged" line has no author). Counting starts at
 * v0.1.115 (callouts.reads_since) or when the person's account was made, whichever is later, so older
 * callouts don't light up the tab.
 */
export const unreadSql = (me: string) => `EXISTS (
  SELECT 1 FROM callout_events e WHERE e.submission_id = s.id AND e.author_id IS DISTINCT FROM ${me}
     AND e.at > coalesce(
       (SELECT r.read_at FROM callout_reads r WHERE r.submission_id = s.id AND r.user_id = ${me}),
       greatest((SELECT (value #>> '{}')::timestamptz FROM settings WHERE key = 'callouts.reads_since'), (SELECT created_at FROM users WHERE id = ${me}))))`;

/** Callouts this person can see: office users all of them, subcontractors only the ones they are on. */
const visibleSql = (me: string, technician: boolean) =>
  technician ? `EXISTS (SELECT 1 FROM callout_members m WHERE m.submission_id = s.id AND m.user_id = ${me})` : 'true';

/** The number on the Callouts tab: callouts with something new for this person. */
export async function badgeCount(user: { id: string; isTechnician: boolean }): Promise<number> {
  const r = await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM submissions s JOIN callouts c ON c.submission_id = s.id WHERE ${visibleSql('$1', user.isTechnician)} AND ${unreadSql('$1')}`,
    [user.id],
  );
  return r?.n ?? 0;
}

/** Opening a callout marks everything on it as seen. */
export async function markRead(subId: string, userId: string): Promise<void> {
  await query(
    `INSERT INTO callout_reads (submission_id, user_id, read_at) VALUES ($1, $2, now()) ON CONFLICT (submission_id, user_id) DO UPDATE SET read_at = now()`,
    [subId, userId],
  );
}
