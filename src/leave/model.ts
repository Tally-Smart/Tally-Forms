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
 * How the two dates on a request are read. 'between' (from v0.1.30, Jandre's rule): the start date is the
 * last day at work and the end date is the day back at work, so the days off are the days in between.
 * 'inclusive': requests made before that, where both dates were days off.
 */
export type DateRule = 'inclusive' | 'between';

/** The first and last calendar day off. Null when there is no day in between. */
export function offRange(start: string, end: string, rule: DateRule = 'between'): { from: string; to: string } | null {
  if (!validIsoDate(start) || !validIsoDate(end)) return null;
  const from = rule === 'between' ? addDays(start, 1) : start;
  const to = rule === 'between' ? addDays(end, -1) : end;
  return to < from ? null : { from, to };
}

/** The first and last working day off (weekends and public holidays at either end left out), for showing. */
export function workingSpan(start: string, end: string, rule: DateRule = 'between'): { from: string; to: string } | null {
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
export function leaveDays(start: string, end: string, rule: DateRule = 'between'): { days: number; holidays: Holiday[] } {
  const r = offRange(start, end, rule);
  return r ? workingDays(r.from, r.to) : { days: 0, holidays: [] };
}

/** True when non-sick leave's first day off is less than 2 days after the day it is asked for. */
export function isShortNotice(type: LeaveType, lastDayAtWork: string, today = todaySA()): boolean {
  return type !== 'sick' && addDays(lastDayAtWork, 1) < addDays(today, NOTICE_DAYS);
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

export const newLeaveSchema = z
  .object({
    leave_type: z.enum(Object.keys(TYPES) as [LeaveType, ...LeaveType[]], { message: 'Choose the type of absence' }),
    start_date: z.string().refine(validIsoDate, 'Last day at work is not a valid date'),
    end_date: z.string().refine(validIsoDate, 'Back at work date is not a valid date'),
    reason: z.string().trim().max(3000).optional().default(''),
    signature: z.unknown(),
  })
  .superRefine((v, ctx) => {
    if (v.leave_type === 'other' && v.reason.length < 3) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Reason for absence is required for Other' });
    if (validIsoDate(v.start_date) && validIsoDate(v.end_date)) {
      if (v.end_date <= v.start_date) ctx.addIssue({ code: 'custom', path: ['end_date'], message: 'The day back at work must be after your last day at work' });
      else if (addDays(v.start_date, MAX_RANGE_DAYS) < v.end_date) ctx.addIssue({ code: 'custom', path: ['end_date'], message: 'Leave can be at most a year long' });
      else if (leaveDays(v.start_date, v.end_date).days === 0) ctx.addIssue({ code: 'custom', path: ['end_date'], message: 'There are no working days between your last day at work and the day you are back (only a weekend or public holidays)' });
    }
    const s = cleanSignature(v.signature);
    if (s === 'bad') ctx.addIssue({ code: 'custom', path: ['signature'], message: 'Your signature could not be read. Please sign again.' });
    else if (!s) ctx.addIssue({ code: 'custom', path: ['signature'], message: 'Your signature is required' });
  });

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
  reason: string;
  signature: Signature;
  short_notice: boolean;
  status: LeaveStatus;
  manager_note: string;
  decided_by_name: string;
  decided_at: Date | null;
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

export async function createLeave(input: z.infer<typeof newLeaveSchema>, user: { id: string; name: string; email: string }): Promise<LeaveRow> {
  const sig = cleanSignature(input.signature) as Signature;
  const days = leaveDays(input.start_date, input.end_date).days;
  const off = workingSpan(input.start_date, input.end_date)!;
  const short = isShortNotice(input.leave_type, input.start_date);
  return tx(async (c) => {
    const row = (
      await c.query<LeaveRow>(
        `INSERT INTO leave_requests (user_id, employee_name, employee_email, leave_type, start_date, end_date, date_rule, off_start, off_end, days, reason, signature, short_notice)
         VALUES ($1, $2, $3, $4, $5, $6, 'between', $7, $8, $9, $10, $11, $12) RETURNING *`,
        [user.id, user.name, user.email, input.leave_type, input.start_date, input.end_date, off.from, off.to, days, input.reason, JSON.stringify(sig), short],
      )
    ).rows[0];
    await c.query(`INSERT INTO leave_events (leave_id, user_name, status, note) VALUES ($1, $2, 'in_review', $3)`, [
      row.id, user.name, short ? `Applied with less than ${NOTICE_DAYS} days' notice` : 'Applied',
    ]);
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
 * Requests still in review are recounted with today's rules (public holidays left out since v0.1.23),
 * so the manager decides on the right number. Decided requests keep the days they were decided on.
 */
export async function recountOpenLeave(log?: (m: string) => void): Promise<void> {
  const rows = (await query<LeaveRow>(`SELECT * FROM leave_requests WHERE status = 'in_review'`)).rows;
  for (const r of rows) {
    const days = workingDaysBetween(isoOf(r.off_start), isoOf(r.off_end));
    if (days === r.days || days === 0) continue;
    await tx(async (c) => {
      await c.query('UPDATE leave_requests SET days = $2, updated_at = now() WHERE id = $1', [r.id, days]);
      await c.query(`INSERT INTO leave_events (leave_id, user_name, status, note) VALUES ($1, 'System', 'in_review', $2)`, [
        r.id, `Days recounted without public holidays: ${r.days} → ${days}`,
      ]);
    });
    log?.(`Leave ${reference(r.number)}: days recounted ${r.days} -> ${days} (public holidays left out)`);
  }
}

// ------------------------------------------------------------------ manager role

/** Make this user the manager (and nobody else). */
export async function setManager(userId: string): Promise<void> {
  await tx(async (c) => {
    await c.query('UPDATE users SET is_manager = false WHERE is_manager AND id <> $1', [userId]);
    await c.query('UPDATE users SET is_manager = true WHERE id = $1', [userId]);
  });
}

/** If nobody is the manager yet, give the role to MANAGER_EMAIL's account (when it exists). */
export async function ensureManager(log?: (m: string) => void): Promise<void> {
  if (await one('SELECT 1 FROM users WHERE is_manager')) return;
  const email = config.managerEmail;
  if (!email) return;
  const u = await one<{ id: string; name: string }>(`SELECT id, name FROM users WHERE email = $1 AND active AND role = 'user'`, [email]);
  if (!u) {
    log?.(`No manager yet: no active user with MANAGER_EMAIL ${email}.`);
    return;
  }
  await setManager(u.id);
  await query(`INSERT INTO audit_log (user_name, action, summary) VALUES ('System', 'user.manager', $1)`, [`Made ${u.name} (${email}) the manager for leave`]);
  log?.(`${u.name} (${email}) is the manager for leave.`);
}

export async function currentManager(): Promise<{ id: string; name: string; email: string } | null> {
  return one('SELECT id, name, email FROM users WHERE is_manager AND active');
}

// ------------------------------------------------------------------ emails

export const typeLabel = (l: Pick<LeaveRow, 'leave_type'>) => TYPES[l.leave_type];
/** The days off, e.g. "Mon 21 Dec 2026 to Fri 8 Jan 2027". */
export const datesText = (l: Pick<LeaveRow, 'off_start' | 'off_end'>) =>
  isoOf(l.off_start) === isoOf(l.off_end) ? fmtDay(l.off_start) : `${fmtDay(l.off_start)} to ${fmtDay(l.off_end)}`;
/** "Last day at work Fri 18 Dec 2026, back at work Mon 11 Jan 2027" (requests from v0.1.30). */
export const workDatesText = (l: Pick<LeaveRow, 'date_rule' | 'start_date' | 'end_date'>) =>
  l.date_rule === 'between' ? `Last day at work ${fmtDay(l.start_date)}, back at work ${fmtDay(l.end_date)}` : '';
export const daysText = (n: number) => `${n} working day${n === 1 ? '' : 's'}`;

export type LeaveMailKind = 'new' | 'decided' | 'cancelled';

/** The email for each step. Exported for tests. */
export function leaveMail(l: LeaveRow, kind: LeaveMailKind, link: string) {
  const ref = reference(l.number);
  const first = (s: string) => s.split(/\s+/)[0] || 'there';
  const head =
    kind === 'new'
      ? { subject: `Leave request ${ref} – ${l.employee_name}, ${typeLabel(l)}`, title: 'Leave request', hi: 'Hi', intro: `${l.employee_name} has applied for leave. Please accept or deny it in Tally Forms.` }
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
    ['Days off', datesText(l)],
    ...(l.date_rule === 'between' ? ([['Last day at work', fmtDay(l.start_date)], ['Back at work', fmtDay(l.end_date)]] as [string, string][]) : []),
    ['Days', daysText(l.days)],
  ];
  if (l.reason) lines.push(['Reason', l.reason]);
  if (kind === 'new' && l.short_notice) lines.push(['Notice', `Less than ${NOTICE_DAYS} days' notice`]);
  if (kind === 'decided' && l.manager_note) lines.push(['Manager note', l.manager_note]);
  const text = `${head.hi},\n\n${head.intro}\n\n${lines.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nOpen it: ${link}\n\nTally Forms\n`;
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
    <p style="color:#6B6B74;font-size:12px">Tally Forms</p></div>`;
  return { subject: head.subject, text, html: htmlBody };
}

/** Send a leave email. Returns sent / failed / not_configured / no_address. Never throws. */
export async function emailLeave(l: LeaveRow, kind: LeaveMailKind, pdf: { name: string; bytes: Buffer } | null, log: (e: unknown, m: string) => void): Promise<string> {
  const to = kind === 'decided' ? l.employee_email : (await currentManager())?.email ?? '';
  if (!to) return 'no_address';
  if (!mailConfigured()) return 'not_configured';
  try {
    const m = leaveMail(l, kind, `${config.publicUrl}/admin/leave/${l.id}`);
    await sendMail({ to: [to], ...m, attachments: pdf ? [{ filename: pdf.name, content: pdf.bytes, contentType: 'application/pdf' }] : undefined });
    return 'sent';
  } catch (e) {
    log(e, `Leave email (${kind}) for ${reference(l.number)} failed`);
    return 'failed';
  }
}

// ------------------------------------------------------------------ Excel report

export const LEAVE_EXCEL_NAME = 'Tally Forms - Leave.xlsx';

export async function leaveWorkbook(): Promise<ExcelJS.Workbook> {
  const rows = (await query<LeaveRow>('SELECT * FROM leave_requests ORDER BY off_start, number')).rows;
  const sa = (d: Date) => new Date(d.getTime() + 2 * 3600_000); // Excel has no time zones: South African time
  const day = (d: Date) => new Date(`${isoOf(d)}T00:00:00Z`);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tally Forms';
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
    { header: 'Last day at work', width: 12 },
    { header: 'Back at work', width: 12 },
    { header: 'First day off', width: 12 },
    { header: 'Last day off', width: 12 },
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
      r.date_rule === 'between' ? day(r.start_date) : '',
      r.date_rule === 'between' ? day(r.end_date) : '',
      day(r.off_start),
      day(r.off_end),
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
    row.getCell(13).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill[r.status] } };
    row.getCell(13).font = { bold: true };
  }
  for (const c of [5, 6, 7, 8]) ws.getColumn(c).numFmt = 'yyyy-mm-dd';
  ws.getColumn(11).numFmt = 'yyyy-mm-dd hh:mm';
  ws.getColumn(15).numFmt = 'yyyy-mm-dd hh:mm';
  styleHead(ws);
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  return wb;
}
