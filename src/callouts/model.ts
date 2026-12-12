import { companyOf, DEFAULT_COMPANY } from '../companies.js';
import { z } from 'zod';
import { one, query, tx } from '../db.js';
import { callout } from '../forms/callout.js';
import { displayValue, normalizeSubmission, searchText } from '../forms/validate.js';
import type { FormData } from '../forms/types.js';
import { esc } from '../lib/html.js';
import { mailConfigured, sendMail } from '../lib/mailer.js';
import { nextReference, withUniqueRetry, getSubmission, processSubmission, type SubmissionRow } from '../lib/submissions.js';
import { imageInfo } from '../site-report/image.js';

// Callouts: a client logs a service ticket from the public link. It is saved as a normal
// submission (reference, PDF, Excel, email to the people set for the form) and gets a tracker:
// New -> Scheduled -> In progress -> Completed, or Cancelled. The client is emailed when the
// callout is received, when it is scheduled and when it is completed.

export const STATUSES = {
  new: 'New',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
} as const;
export type Status = keyof typeof STATUSES;
export const STATUS_KEYS = Object.keys(STATUSES) as Status[];
export const OPEN_STATUSES: Status[] = ['new', 'scheduled', 'in_progress'];

/** Pill colour for each status (classes from admin.css). */
export const STATUS_TONE: Record<Status, string> = {
  new: 'new',
  scheduled: 'wait',
  in_progress: 'warn',
  completed: 'ok',
  cancelled: 'bad',
};

export const MAX_PHOTOS = 6;
export const MAX_PHOTO_BYTES = 4_000_000;

type Log = { error: (o: unknown, m?: string) => void };
let log: Log = { error: (o, m) => console.error(m ?? '', o) };
export function setCalloutLogger(l: Log) {
  log = l;
}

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
           VALUES ($1, $2, $3, $4, $5, $6, 'final', 'pending', $7) RETURNING id`,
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

/** After a callout is saved: PDF, email to the people set for the form, Excel, and the client's confirmation. Never throws. */
export async function processCallout(id: string): Promise<void> {
  await processSubmission(id);
  const sub = await getSubmission(id);
  if (!sub) return;
  const result = await emailClient(sub, 'received', null, '');
  await query(`UPDATE callout_events SET client_email = $2 WHERE id = (SELECT min(id) FROM callout_events WHERE submission_id = $1)`, [id, result]).catch((e) =>
    log.error(e, 'Could not record the client email'),
  );
}

export const trackerSchema = z
  .object({
    status: z.enum(STATUS_KEYS as [Status, ...Status[]], { message: 'Choose a status' }),
    scheduled_date: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/, 'must be a date').optional().default(''),
    scheduled_time: z.string().trim().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/, 'must be a time like 09:30').optional().default(''),
    technician: z.string().trim().max(120).optional().default(''),
    note: z.string().trim().max(5000).optional().default(''),
    client_message: z.string().trim().max(2000).optional().default(''),
    // Checkbox: "on" when ticked, missing when not.
    notify_client: z.string().optional(),
  })
  .refine((v) => v.status !== 'scheduled' || v.scheduled_date, { message: 'Choose the date the callout is scheduled for', path: ['scheduled_date'] });
export type TrackerInput = z.infer<typeof trackerSchema>;

/** Which client email (if any) a tracker change calls for. */
export function clientEmailFor(before: CalloutRow, next: TrackerInput): 'scheduled' | 'rescheduled' | 'completed' | null {
  if (!next.notify_client) return null;
  if (next.status === 'completed' && before.status !== 'completed') return 'completed';
  if (next.status === 'scheduled') {
    if (before.status !== 'scheduled') return 'scheduled';
    const moved = (before.scheduled_date ?? '') !== next.scheduled_date || before.scheduled_time !== next.scheduled_time || before.technician !== next.technician;
    return moved ? 'rescheduled' : null;
  }
  return null;
}

/** Update the tracker, record it in the history and email the client when the change calls for it. */
export async function updateTracker(sub: SubmissionRow, before: CalloutRow, next: TrackerInput, userName: string): Promise<{ row: CalloutRow; clientEmail: string }> {
  const keepSchedule = next.status !== 'new';
  const date = keepSchedule && next.scheduled_date ? next.scheduled_date : null;
  const time = keepSchedule ? next.scheduled_time : '';
  const tech = keepSchedule ? next.technician : '';
  const row = (await one<CalloutRow>(
    `UPDATE callouts SET status = $2, scheduled_date = $3, scheduled_time = $4, technician = $5, updated_at = now(),
            status_changed_at = CASE WHEN status <> $2 THEN now() ELSE status_changed_at END
      WHERE submission_id = $1 RETURNING ${CALLOUT_COLS}`,
    [sub.id, next.status, date, time, tech],
  ))!;
  const kind = clientEmailFor(before, { ...next, scheduled_date: date ?? '', scheduled_time: time, technician: tech });
  const clientEmail = kind ? await emailClient(sub, kind, row, next.client_message) : '';
  await query(
    `INSERT INTO callout_events (submission_id, user_name, status, note, client_message, client_email) VALUES ($1, $2, $3, $4, $5, $6)`,
    [sub.id, userName, next.status, next.note, kind ? next.client_message : '', clientEmail],
  );
  return { row, clientEmail };
}

// ------------------------------------------------------------------ client emails

export function fmtSchedule(row: Pick<CalloutRow, 'scheduled_date' | 'scheduled_time'>): string {
  if (!row.scheduled_date) return '';
  const day = new Date(`${row.scheduled_date}T00:00:00Z`).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return row.scheduled_time ? `${day} at ${row.scheduled_time}` : day;
}

type ClientMailKind = 'received' | 'scheduled' | 'rescheduled' | 'completed';

/** The client's email for a stage. Exported for tests. */
export function clientMail(sub: Pick<SubmissionRow, 'reference' | 'data'> & { company?: string }, kind: ClientMailKind, row: Pick<CalloutRow, 'scheduled_date' | 'scheduled_time' | 'technician'> | null, message: string) {
  const d = sub.data;
  const co = companyOf(sub.company);
  const name = String(d.contact_name ?? '').split(/\s+/)[0] || 'there';
  const site = [d.site_name, d.company].filter(Boolean).join(', ');
  const when = row ? fmtSchedule(row) : '';
  const head: Record<ClientMailKind, { subject: string; title: string; intro: string }> = {
    received: {
      subject: `Callout received – ${sub.reference}`,
      title: 'Callout received',
      intro: `Thank you, we have received your callout and logged it as ${sub.reference}. We will email you again once a technician has been scheduled.`,
    },
    scheduled: {
      subject: `Callout scheduled – ${sub.reference}`,
      title: 'Callout scheduled',
      intro: `Your callout ${sub.reference} has been scheduled.`,
    },
    rescheduled: {
      subject: `Callout rescheduled – ${sub.reference}`,
      title: 'Callout rescheduled',
      intro: `The visit for your callout ${sub.reference} has changed. Here are the new details.`,
    },
    completed: {
      subject: `Callout completed – ${sub.reference}`,
      title: 'Callout completed',
      intro: `Your callout ${sub.reference} has been completed. If the problem comes back, please log a new callout and mention this reference.`,
    },
  };
  const h = head[kind];
  const lines: [string, string][] = [
    ['Reference', sub.reference],
    ['Site', site],
    ['System', displayValue('text', d.system_type)],
    ['Urgency', displayValue('text', d.urgency)],
  ];
  if ((kind === 'scheduled' || kind === 'rescheduled') && when) lines.push(['Scheduled for', when]);
  if ((kind === 'scheduled' || kind === 'rescheduled') && row?.technician) lines.push(['Technician', row.technician]);
  if (kind === 'received') lines.push(["What's wrong", displayValue('textarea', d.fault_description)]);
  const shown = lines.filter(([, v]) => v);
  const text = `Hi ${name},\n\n${h.intro}\n\n${shown.map(([k, v]) => `${k}: ${v}`).join('\n')}${message ? `\n\n${message}` : ''}\n\nKind regards\n${co.emailSignOff.name}\n${co.emailSignOff.website}\n`;
  const htmlBody = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#18181B;max-width:600px">
    <div style="background:${co.theme.head};color:#fff;padding:14px 18px;border-bottom:5px solid ${co.theme.accent}">
      <div style="color:${co.theme.kicker};font-size:11px;letter-spacing:4px;font-weight:bold">${esc(co.name.toUpperCase())}</div>
      <div style="font-size:20px;font-weight:bold;text-transform:uppercase">${esc(h.title)}</div>
      <div style="color:#A1A1AA;font-size:12px">NO. ${esc(sub.reference)}</div></div>
    <p>Hi ${esc(name)},</p>
    <p>${esc(h.intro)}</p>
    <table style="border-collapse:collapse">${shown
      .map(([k, v]) => `<tr><td style="padding:3px 14px 3px 0;color:#6B6B74;font-size:12px;text-transform:uppercase;vertical-align:top">${esc(k)}</td><td style="padding:3px 0;font-weight:bold;white-space:pre-wrap">${esc(v)}</td></tr>`)
      .join('')}</table>
    ${message ? `<p style="white-space:pre-wrap;border-left:4px solid ${co.theme.accent};padding:6px 12px;background:#F6F6F7">${esc(message)}</p>` : ''}
    <p>Kind regards<br><b>${esc(co.emailSignOff.name)}</b><br><a href="https://${esc(co.emailSignOff.website)}" style="color:${co.theme.accent}">${esc(co.emailSignOff.website)}</a></p></div>`;
  return { subject: h.subject, text, html: htmlBody };
}

/** Email the client. Returns sent / failed / not_configured / no_address. Never throws. */
export async function emailClient(sub: SubmissionRow, kind: ClientMailKind, row: CalloutRow | null, message: string): Promise<string> {
  const to = String(sub.data.contact_email ?? '').trim();
  if (!to) return 'no_address';
  if (!mailConfigured()) return 'not_configured';
  try {
    const m = clientMail(sub, kind, row, message);
    await sendMail({ to: [to], ...m });
    return 'sent';
  } catch (e) {
    log.error(e, `Client email (${kind}) for ${sub.reference} failed`);
    return 'failed';
  }
}
