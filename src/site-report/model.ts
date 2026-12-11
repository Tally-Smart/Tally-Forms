import type { PoolClient } from 'pg';
import { one, query, tx } from '../db.js';
import { siteReport } from '../forms/site-report.js';
import { normalizeSubmission, searchText } from '../forms/validate.js';
import type { FormData, FormDef } from '../forms/types.js';
import { dataWithoutSignatureImages, draftReference, getSubmission, nextReference, withUniqueRetry, type SubmissionRow } from '../lib/submissions.js';
import type { ImageInfo } from './image.js';

// Site Report drafts: started in the backend by a technician or a project manager (the owner).
// The owner edits it until a project manager makes the final submit.

export const MAX_DRAWINGS = 12;
export const MAX_PHOTOS = 80;
export const MAX_FILE_BYTES = 14 * 1024 * 1024; // under nginx client_max_body_size 15m
const MAX_DESCRIPTION = 2000;
const MAX_NAME = 120;

export interface ReportFile {
  id: string;
  kind: 'drawing' | 'photo';
  position: number;
  name: string;
  mime: string;
  width: number;
  height: number;
  description: string;
  pin_drawing: string | null;
  pin_x: number | null;
  pin_y: number | null;
  /** When and where a photo was taken (see cleanStamp). */
  taken_at: Date | null;
  taken_source: 'photo' | 'device' | 'file' | null;
  lat: number | null;
  lng: number | null;
  geo_accuracy: number | null;
  geo_source: 'photo' | 'device' | null;
}

export interface PhotoStamp {
  taken_at: Date | null;
  taken_source: 'photo' | 'device' | 'file' | null;
  lat: number | null;
  lng: number | null;
  geo_accuracy: number | null;
  geo_source: 'photo' | 'device' | null;
}

const NO_STAMP: PhotoStamp = { taken_at: null, taken_source: null, lat: null, lng: null, geo_accuracy: null, geo_source: null };

/**
 * Time and place a photo was taken, as sent by the page with the upload (query string):
 * taken_at (ISO time), taken_src (photo = its EXIF, device = the phone's clock when added,
 * file = the file's date), lat, lng, acc (metres), geo_src (photo | device). Anything that does not
 * make sense is left out rather than refused, so a photo is never lost over its stamp.
 */
export function cleanStamp(q: Record<string, unknown>): PhotoStamp {
  const out: PhotoStamp = { ...NO_STAMP };
  const t = typeof q.taken_at === 'string' ? new Date(q.taken_at) : null;
  // Not before digital cameras, and not more than a day in the future (a phone's clock can be off).
  if (t && !Number.isNaN(t.getTime()) && t.getUTCFullYear() >= 1990 && t.getTime() < Date.now() + 86_400_000) {
    out.taken_at = t;
    out.taken_source = q.taken_src === 'photo' || q.taken_src === 'file' ? q.taken_src : 'device';
  }
  const lat = Number(q.lat);
  const lng = Number(q.lng);
  if (q.lat !== undefined && q.lng !== undefined && q.lat !== '' && q.lng !== '' && Number.isFinite(lat) && Number.isFinite(lng)
      && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) {
    out.lat = Math.round(lat * 1e6) / 1e6;
    out.lng = Math.round(lng * 1e6) / 1e6;
    out.geo_source = q.geo_src === 'photo' ? 'photo' : 'device';
    const acc = Number(q.acc);
    out.geo_accuracy = q.acc !== undefined && q.acc !== '' && Number.isFinite(acc) && acc >= 0 ? Math.min(Math.round(acc), 100000) : null;
  }
  return out;
}

export interface ReportFileWithBytes extends ReportFile {
  bytes: Buffer;
}

const FILE_COLS = 'id, kind, position, name, mime, width, height, description, pin_drawing, pin_x, pin_y, taken_at, taken_source, lat, lng, geo_accuracy, geo_source';

/** Same form, but nothing is required yet: a draft can be saved half filled in. */
const draftDef: FormDef = { ...siteReport, fields: siteReport.fields.map((f) => ({ ...f, required: false })) };

export async function listFiles(submissionId: string, db?: PoolClient): Promise<ReportFile[]> {
  return (await query<ReportFile>(`SELECT ${FILE_COLS} FROM submission_files WHERE submission_id = $1 ORDER BY kind, position`, [submissionId], db)).rows;
}

export async function listFilesWithBytes(submissionId: string): Promise<ReportFileWithBytes[]> {
  return (await query<ReportFileWithBytes>(`SELECT ${FILE_COLS}, bytes FROM submission_files WHERE submission_id = $1 ORDER BY kind, position`, [submissionId])).rows;
}

export async function getFile(submissionId: string, fileId: string): Promise<{ mime: string; bytes: Buffer; name: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(fileId)) return null;
  return one('SELECT mime, bytes, name FROM submission_files WHERE id = $1 AND submission_id = $2', [fileId, submissionId]);
}

/** Clean the site details. `final` makes the required fields required. */
export function cleanDetails(input: unknown, final: boolean): { data: FormData; errors: string[] } {
  return normalizeSubmission(final ? siteReport : draftDef, input);
}

async function refreshCounts(sub: SubmissionRow, data: FormData, c?: PoolClient): Promise<FormData> {
  const n = (await query<{ kind: string; n: number }>('SELECT kind, count(*)::int AS n FROM submission_files WHERE submission_id = $1 GROUP BY kind', [sub.id], c)).rows;
  const count = (k: string) => n.find((r) => r.kind === k)?.n ?? 0;
  const out = { ...data, drawing_count: count('drawing'), photo_count: count('photo') };
  await query('UPDATE submissions SET data = $2, search_text = $3 WHERE id = $1', [sub.id, JSON.stringify(out), searchText(siteReport, out, sub.reference)], c);
  sub.data = out;
  return out;
}

/** A signed-in technician or project manager starts a report; they are its owner. */
export async function createReport(data: FormData, meta: { ownerId: string; ip: string; userAgent: string }, company = 'tally-solutions'): Promise<{ id: string; reference: string }> {
  const reference = draftReference(siteReport);
  const full = { ...data, drawing_count: 0, photo_count: 0 };
  const row = await one<{ id: string }>(
    `INSERT INTO submissions (form_slug, reference, data, search_text, ip, user_agent, status, email_status, owner_id, company)
     VALUES ($1, $2, $3, $4, $5, $6, 'draft', 'draft', $7, $8) RETURNING id`,
    [siteReport.slug, reference, JSON.stringify(full), searchText(siteReport, full, reference), meta.ip, meta.userAgent.slice(0, 300), meta.ownerId, company],
  );
  return { id: row!.id, reference };
}

export interface OwnReport {
  id: string;
  reference: string;
  status: string;
  data: FormData;
  created_at: Date;
  finalised_at: Date | null;
}

/** A technician's own reports, those still open first, newest first. */
export async function listOwnReports(ownerId: string): Promise<OwnReport[]> {
  return (
    await query<OwnReport>(
      `SELECT id, reference, status, ${dataWithoutSignatureImages()} AS data, created_at, finalised_at
         FROM submissions
        WHERE owner_id = $1 AND form_slug = $2
        ORDER BY (status = 'final'), created_at DESC
        LIMIT 200`,
      [ownerId, siteReport.slug],
    )
  ).rows;
}

export class ReportError extends Error {
  constructor(message: string, public details?: string[]) {
    super(message);
  }
}

export async function addFile(sub: SubmissionRow, kind: 'drawing' | 'photo', info: ImageInfo, bytes: Buffer, name: string, stamp: PhotoStamp = NO_STAMP): Promise<ReportFile> {
  const st = kind === 'photo' ? stamp : NO_STAMP;
  return tx(async (c) => {
    // Lock the report so two uploads at once get different positions.
    await c.query('SELECT 1 FROM submissions WHERE id = $1 FOR UPDATE', [sub.id]);
    const n = await one<{ n: number; last: number }>(
      'SELECT count(*)::int AS n, coalesce(max(position), 0)::int AS last FROM submission_files WHERE submission_id = $1 AND kind = $2',
      [sub.id, kind],
      c,
    );
    const max = kind === 'drawing' ? MAX_DRAWINGS : MAX_PHOTOS;
    if (n!.n >= max) throw new ReportError(`No more than ${max} ${kind}s per report.`);
    const f = await one<ReportFile>(
      `INSERT INTO submission_files (submission_id, kind, position, name, mime, width, height, bytes,
                                     taken_at, taken_source, lat, lng, geo_accuracy, geo_source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING ${FILE_COLS}`,
      [sub.id, kind, n!.last + 1, name.trim().slice(0, MAX_NAME), info.mime, info.width, info.height, bytes,
        st.taken_at, st.taken_source, st.lat, st.lng, st.geo_accuracy, st.geo_source],
      c,
    );
    await refreshCounts(sub, sub.data, c);
    return f!;
  });
}

export async function deleteFile(sub: SubmissionRow, fileId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(fileId)) return false;
  return tx(async (c) => {
    const r = await c.query('DELETE FROM submission_files WHERE id = $1 AND submission_id = $2', [fileId, sub.id]);
    await refreshCounts(sub, sub.data, c);
    return r.rowCount === 1;
  });
}

interface PhotoEdit {
  id: string;
  description?: unknown;
  pin?: unknown;
}

/**
 * Save the site details, drawing names and each photo's description and position.
 * Only the files named are changed, so a phone and a laptop editing the same report
 * don't remove each other's photos. Files are added and removed one by one.
 */
export async function saveReport(sub: SubmissionRow, body: unknown): Promise<{ errors: string[] }> {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const { data, errors } = b.details ? cleanDetails(b.details, false) : { data: sub.data, errors: [] as string[] };
  if (errors.length) return { errors };
  const photos = Array.isArray(b.photos) ? (b.photos as PhotoEdit[]).slice(0, MAX_PHOTOS) : [];
  const drawings = Array.isArray(b.drawings) ? (b.drawings as { id: string; name?: unknown }[]).slice(0, MAX_DRAWINGS) : [];
  await tx(async (c) => {
    const files = await listFiles(sub.id, c);
    const drawingIds = new Set(files.filter((f) => f.kind === 'drawing').map((f) => f.id));
    const photoIds = new Set(files.filter((f) => f.kind === 'photo').map((f) => f.id));
    for (const d of drawings) {
      if (!d || !drawingIds.has(d.id) || typeof d.name !== 'string') continue;
      await c.query('UPDATE submission_files SET name = $3, updated_at = now() WHERE id = $1 AND submission_id = $2', [d.id, sub.id, d.name.trim().slice(0, MAX_NAME)]);
    }
    for (const p of photos) {
      if (!p || !photoIds.has(p.id)) continue;
      const description = typeof p.description === 'string' ? p.description.trim().slice(0, MAX_DESCRIPTION) : null;
      const pin = cleanPin(p.pin, drawingIds);
      if (description !== null) {
        await c.query('UPDATE submission_files SET description = $3, updated_at = now() WHERE id = $1 AND submission_id = $2', [p.id, sub.id, description]);
      }
      if (pin !== undefined) {
        await c.query('UPDATE submission_files SET pin_drawing = $3, pin_x = $4, pin_y = $5, updated_at = now() WHERE id = $1 AND submission_id = $2', [
          p.id, sub.id, pin?.drawing ?? null, pin?.x ?? null, pin?.y ?? null,
        ]);
      }
    }
    await refreshCounts(sub, data, c);
  });
  return { errors: [] };
}

/** undefined: leave the position as it is; null: take it off the drawing. */
export function cleanPin(v: unknown, drawingIds: Set<string>): { drawing: string; x: number; y: number } | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const x = Number(o.x);
  const y = Number(o.y);
  if (typeof o.drawing !== 'string' || !drawingIds.has(o.drawing)) return undefined;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return undefined;
  return { drawing: o.drawing, x, y };
}

/** What still stops a final submit, in plain words. */
export function finalProblems(data: FormData, files: ReportFile[]): string[] {
  const problems = cleanDetails(data, true).errors;
  const photos = files.filter((f) => f.kind === 'photo');
  if (!photos.length) problems.push('Add at least one photo');
  photos.forEach((p, i) => {
    if (!p.description.trim()) problems.push(`Photo ${i + 1}: add a description`);
  });
  return problems;
}

/**
 * The technician's Submit: the report goes to the project managers as a first draft
 * (still SR-DRAFT-…). The technician can still change it until the final submit.
 */
export async function submitForReview(sub: SubmissionRow): Promise<void> {
  const problems = finalProblems(sub.data, await listFiles(sub.id));
  if (problems.length) throw new ReportError('The report is not complete yet', problems);
  const r = await query(`UPDATE submissions SET status = 'review', email_status = 'awaiting_review' WHERE id = $1 AND status = 'draft'`, [sub.id]);
  if (r.rowCount !== 1) throw new ReportError('This report has already been submitted.');
  sub.status = 'review';
  sub.email_status = 'awaiting_review';
}

/**
 * A project manager's final submit in the backend: real reference (SR-261209-AB12), PDF and Excel
 * follow, no more editing. Email is a separate step (Email now), as for the other forms.
 */
export async function finaliseReport(sub: SubmissionRow, by: string): Promise<SubmissionRow> {
  const files = await listFiles(sub.id);
  const problems = finalProblems(sub.data, files);
  if (problems.length) throw new ReportError('The report is not complete yet', problems);
  const { data } = cleanDetails(sub.data, true);
  const full = { ...data, drawing_count: sub.data.drawing_count ?? 0, photo_count: sub.data.photo_count ?? 0 };
  await withUniqueRetry((attempt) =>
    tx(async (c) => {
      const ref = await nextReference(siteReport, full, c, attempt);
      const r = await c.query(
        `UPDATE submissions SET data = $2, reference = $3, search_text = $4, status = 'final', email_status = 'not_sent',
            finalised_at = now(), finalised_by = $5, pdf_file = NULL
          WHERE id = $1 AND status IN ('draft', 'review')`,
        [sub.id, JSON.stringify(full), ref, searchText(siteReport, full, ref), by.slice(0, 120)],
      );
      if (r.rowCount !== 1) throw new ReportError('This report has already had its final submit.');
      return ref;
    }),
  );
  return (await getSubmission(sub.id))!;
}
