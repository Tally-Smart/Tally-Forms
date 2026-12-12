import ExcelJS from 'exceljs';
import { z } from 'zod';
import { config } from '../config.js';
import { one, query, tx } from '../db.js';
import type { Signature } from '../forms/types.js';
import { cleanSignature } from '../forms/validate.js';
import { esc } from '../lib/html.js';
import { mailConfigured, sendMail } from '../lib/mailer.js';
import { holidaysBetween } from '../leave/holidays.js';
import { STATUSES, STATUS_TONE, addDays, managerEmails, fmtDay, isoOf, todaySA, validIsoDate, type LeaveStatus } from '../leave/model.js';

// Overtime requests: an Employee portal form for signed-in staff (not technicians). Like leave, each
// request waits in review until the manager (or the developer, while they have manager rights) accepts
// or denies it. One request is for one project or job and can cover several days.

export { STATUSES, STATUS_TONE };
export type OvertimeStatus = LeaveStatus;

export const reference = (n: number) => `OT-${String(n).padStart(3, '0')}`;

/** Most days on one request (a month's worth). */
export const MAX_DAYS = 31;
/**
 * Overtime is asked for in advance only (Jandre, 2026-12-12): every day must be today or later, and a
 * line for today must start later than now. Nothing can be claimed for days already worked. Older
 * requests made before this rule stay as they are. Up to a year ahead.
 */
export const AHEAD_DAYS = 365;

/** The time now in South Africa, as HH:MM. */
export function nowTimeSA(now = new Date()): string {
  return now.toLocaleTimeString('en-GB', { timeZone: 'Africa/Johannesburg', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Why a planned overtime line is too late to ask for, or '' when it is fine. */
export function pastIssue(date: string, start: string, now = new Date()): string {
  const today = todaySA(now);
  if (date < today) return 'overtime can only be asked for ahead of time, not for a day that has passed';
  if (date === today && validTime(start) && start <= nowTimeSA(now)) return 'that start time today has already passed. Overtime can only be asked for ahead of time';
  return '';
}

// ------------------------------------------------------------------ hours and rates

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const validTime = (s: string) => HHMM.test(s);
const mins = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** Minutes worked from start to end, less the break. An end before the start runs past midnight. */
export function shiftMinutes(start: string, end: string, breakMinutes = 0): number {
  if (!validTime(start) || !validTime(end) || start === end) return 0;
  const span = (mins(end) - mins(start) + 1440) % 1440;
  return Math.max(0, span - Math.max(0, breakMinutes));
}

/** "2.5 h", "8 h", "0.75 h" */
export function fmtHours(minutes: number): string {
  const h = Math.round((minutes / 60) * 100) / 100;
  return `${h} h`;
}

/** Decimal hours for Excel. */
export const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

export type Rate = '1.5' | '2';
export interface DayKind {
  rate: Rate;
  /** Weekday, Saturday, Sunday or the public holiday's name. */
  label: string;
}

/**
 * The usual South African overtime rate for a day: double time on a Sunday or public holiday,
 * time and a half otherwise. Shown for information only: nothing is paid out from here.
 */
export function dayKind(iso: string): DayKind {
  const hol = holidaysBetween(iso, iso)[0];
  if (hol) return { rate: '2', label: hol.name };
  const wd = new Date(`${iso}T00:00:00Z`).getUTCDay();
  if (wd === 0) return { rate: '2', label: 'Sunday' };
  if (wd === 6) return { rate: '1.5', label: 'Saturday' };
  return { rate: '1.5', label: 'Weekday' };
}

export const rateText = (r: Rate) => (r === '2' ? '2x' : '1.5x');

// ------------------------------------------------------------------ input

const dayInput = z.object({
  date: z.string().refine(validIsoDate, 'A date is not valid'),
  start: z.string().refine(validTime, 'A start time is not valid'),
  end: z.string().refine(validTime, 'An end time is not valid'),
  break_minutes: z.coerce.number({ message: 'Break must be minutes' }).int('Break must be whole minutes').min(0, 'Break can’t be negative').max(600, 'Break is too long').optional().default(0),
});

export const newOvertimeSchema = z
  .object({
    project: z.string().trim().min(2, 'Say which project or job the overtime is for').max(200, 'Project or job is too long'),
    job_ref: z.string().trim().max(60, 'Job number is too long').optional().default(''),
    work_done: z.string().trim().min(3, 'Describe the work to be done').max(3000, 'Work description is too long'),
    days: z.array(dayInput, { message: 'Add at least one day' }).min(1, 'Add at least one day').max(MAX_DAYS, `At most ${MAX_DAYS} days on one request`),
    signature: z.unknown(),
  })
  .superRefine((v, ctx) => {
    const today = todaySA();
    const seen = new Set<string>();
    v.days.forEach((d, i) => {
      const n = `Day ${i + 1}`;
      if (d.start === d.end) ctx.addIssue({ code: 'custom', path: ['days', i], message: `${n}: the start and end time are the same` });
      else if (shiftMinutes(d.start, d.end, d.break_minutes) <= 0) ctx.addIssue({ code: 'custom', path: ['days', i], message: `${n}: the break is as long as the shift` });
      const late = validIsoDate(d.date) ? pastIssue(d.date, d.start) : '';
      if (late) ctx.addIssue({ code: 'custom', path: ['days', i], message: `${n}: ${late}` });
      if (d.date > addDays(today, AHEAD_DAYS)) ctx.addIssue({ code: 'custom', path: ['days', i], message: `${n}: that date is more than a year ahead` });
      const key = `${d.date} ${d.start}`;
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: ['days', i], message: `${n}: the same date and start time is on the list twice` });
      seen.add(key);
    });
    const s = cleanSignature(v.signature);
    if (s === 'bad') ctx.addIssue({ code: 'custom', path: ['signature'], message: 'Your signature could not be read. Please sign again.' });
    else if (!s) ctx.addIssue({ code: 'custom', path: ['signature'], message: 'Your signature is required' });
  });

export const decisionSchema = z.object({
  status: z.enum(['accepted', 'denied'], { message: 'Choose Accepted or Denied' }),
  note: z.string().trim().max(3000).optional().default(''),
});

// ------------------------------------------------------------------ rows

export interface OvertimeRow {
  id: string;
  number: number;
  user_id: string | null;
  employee_name: string;
  employee_email: string;
  project: string;
  job_ref: string;
  work_done: string;
  minutes: number;
  signature: Signature;
  status: OvertimeStatus;
  manager_note: string;
  decided_by_name: string;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
  /** Filled in by the list queries. */
  first_date?: Date;
  last_date?: Date;
  day_count?: number;
}

export interface OvertimeDay {
  pos: number;
  work_date: Date;
  start_time: string;
  end_time: string;
  break_minutes: number;
  minutes: number;
  rate: Rate;
  day_note: string;
}

export interface OvertimeEvent {
  at: Date;
  user_name: string;
  status: OvertimeStatus;
  note: string;
}

/** Columns for lists: the request plus its first and last day and how many days. */
export const LIST_SELECT = `o.*, d.first_date, d.last_date, d.day_count
  FROM overtime_requests o
  LEFT JOIN LATERAL (SELECT min(work_date) AS first_date, max(work_date) AS last_date, count(*)::int AS day_count FROM overtime_days WHERE overtime_id = o.id) d ON true`;

export async function getOvertime(id: string): Promise<OvertimeRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one<OvertimeRow>(`SELECT ${LIST_SELECT} WHERE o.id = $1`, [id]);
}

export async function overtimeDays(id: string): Promise<OvertimeDay[]> {
  return (await query<OvertimeDay>('SELECT pos, work_date, start_time, end_time, break_minutes, minutes, rate, day_note FROM overtime_days WHERE overtime_id = $1 ORDER BY pos', [id])).rows;
}

export async function overtimeEvents(id: string): Promise<OvertimeEvent[]> {
  return (await query<OvertimeEvent>('SELECT at, user_name, status, note FROM overtime_events WHERE overtime_id = $1 ORDER BY at, id', [id])).rows;
}

/** The days as they are stored: sorted by date and start, with minutes and rate worked out here. */
export function planDays(days: z.infer<typeof newOvertimeSchema>['days']) {
  return [...days]
    .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start))
    .map((d, i) => {
      const k = dayKind(d.date);
      return { pos: i + 1, date: d.date, start: d.start, end: d.end, break_minutes: d.break_minutes, minutes: shiftMinutes(d.start, d.end, d.break_minutes), rate: k.rate, note: k.label };
    });
}

export async function createOvertime(input: z.infer<typeof newOvertimeSchema>, user: { id: string; name: string; email: string }): Promise<OvertimeRow> {
  const sig = cleanSignature(input.signature) as Signature;
  const days = planDays(input.days);
  const total = days.reduce((n, d) => n + d.minutes, 0);
  const id = await tx(async (c) => {
    const row = (
      await c.query<{ id: string }>(
        `INSERT INTO overtime_requests (user_id, employee_name, employee_email, project, job_ref, work_done, minutes, signature)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [user.id, user.name, user.email, input.project, input.job_ref, input.work_done, total, JSON.stringify(sig)],
      )
    ).rows[0];
    for (const d of days) {
      await c.query(
        `INSERT INTO overtime_days (overtime_id, pos, work_date, start_time, end_time, break_minutes, minutes, rate, day_note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [row.id, d.pos, d.date, d.start, d.end, d.break_minutes, d.minutes, d.rate, d.note],
      );
    }
    await c.query(`INSERT INTO overtime_events (overtime_id, user_name, status, note) VALUES ($1, $2, 'in_review', 'Submitted')`, [row.id, user.name]);
    return row.id;
  });
  return (await getOvertime(id))!;
}

/** The manager accepts or denies (and can change a decision later). */
export async function decide(o: OvertimeRow, next: z.infer<typeof decisionSchema>, managerName: string): Promise<OvertimeRow> {
  await tx(async (c) => {
    await c.query(`UPDATE overtime_requests SET status = $2, manager_note = $3, decided_by_name = $4, decided_at = now(), updated_at = now() WHERE id = $1`, [o.id, next.status, next.note, managerName]);
    await c.query('INSERT INTO overtime_events (overtime_id, user_name, status, note) VALUES ($1, $2, $3, $4)', [o.id, managerName, next.status, next.note]);
  });
  return (await getOvertime(o.id))!;
}

/** The employee takes back a request that is still in review. */
export async function cancelOvertime(o: OvertimeRow, userName: string): Promise<OvertimeRow> {
  await tx(async (c) => {
    const r = await c.query(`UPDATE overtime_requests SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'in_review'`, [o.id]);
    if (r.rowCount) await c.query(`INSERT INTO overtime_events (overtime_id, user_name, status, note) VALUES ($1, $2, 'cancelled', 'Cancelled by the employee')`, [o.id, userName]);
  });
  return (await getOvertime(o.id))!;
}

// ------------------------------------------------------------------ text

export const datesText = (o: Pick<OvertimeRow, 'first_date' | 'last_date'>) => {
  if (!o.first_date || !o.last_date) return '';
  return isoOf(o.first_date) === isoOf(o.last_date) ? fmtDay(o.first_date) : `${fmtDay(o.first_date)} to ${fmtDay(o.last_date)}`;
};
export const daysCountText = (n = 0) => `${n} day${n === 1 ? '' : 's'}`;
export const projectText = (o: Pick<OvertimeRow, 'project' | 'job_ref'>) => (o.job_ref ? `${o.project} (${o.job_ref})` : o.project);

/** Hours split by rate, e.g. { '1.5': 300, '2': 120 } in minutes. */
export function byRate(days: Pick<OvertimeDay, 'rate' | 'minutes'>[]): Record<Rate, number> {
  const out: Record<Rate, number> = { '1.5': 0, '2': 0 };
  for (const d of days) out[d.rate] += d.minutes;
  return out;
}

// ------------------------------------------------------------------ emails

export type OvertimeMailKind = 'new' | 'decided' | 'cancelled';

/** The email for each step. Exported for tests. */
export function overtimeMail(o: OvertimeRow, days: OvertimeDay[], kind: OvertimeMailKind, link: string) {
  const ref = reference(o.number);
  const first = (s: string) => s.split(/\s+/)[0] || 'there';
  const ok = o.status === 'accepted';
  const head =
    kind === 'new'
      ? { subject: `Overtime request ${ref} – ${o.employee_name}, ${fmtHours(o.minutes)}`, title: 'Overtime request', hi: 'Hi', intro: `${o.employee_name} is asking for permission to work overtime. Please accept or deny it in Tally Smart Portal before the work starts.` }
      : kind === 'cancelled'
        ? { subject: `Overtime request ${ref} cancelled – ${o.employee_name}`, title: 'Overtime cancelled', hi: 'Hi', intro: `${o.employee_name} cancelled this overtime request. Nothing more is needed.` }
        : {
            subject: `Your overtime request ${ref} was ${ok ? 'accepted' : 'denied'}`,
            title: `Overtime ${ok ? 'accepted' : 'denied'}`,
            hi: `Hi ${first(o.employee_name)}`,
            intro: `${o.decided_by_name || 'The manager'} has ${ok ? 'accepted' : 'denied'} your overtime request.${ok ? ' You have permission to work the overtime below.' : ' Please don’t work this overtime.'}`,
          };
  const lines: [string, string][] = [
    ['Reference', ref],
    ['Employee', o.employee_name],
    ['Project / job', projectText(o)],
    ['Dates', datesText(o)],
    ['Total', `${fmtHours(o.minutes)} over ${daysCountText(days.length)}`],
    ['Work to be done', o.work_done],
  ];
  if (kind === 'decided' && o.manager_note) lines.push(['Manager note', o.manager_note]);
  const dayLine = (d: OvertimeDay) => `${fmtDay(d.work_date)}  ${d.start_time}–${d.end_time}${d.break_minutes ? `, ${d.break_minutes} min break` : ''}  ${fmtHours(d.minutes)}  ${rateText(d.rate)} (${d.day_note})`;
  const text = `${head.hi},\n\n${head.intro}\n\n${lines.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nDays:\n${days.map(dayLine).join('\n')}\n\nOpen it: ${link}\n\nTally Smart Portal\n`;
  const colour = kind === 'decided' ? (ok ? '#15803D' : '#B91C1C') : '#D60000';
  const td = 'padding:4px 10px 4px 0;border-top:1px solid #E4E4E7;font-size:13px';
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
    <table style="border-collapse:collapse;margin-top:12px"><tr>${['Date', 'Time', 'Break', 'Hours', 'Rate'].map((h) => `<th style="text-align:left;padding:4px 10px 4px 0;font-size:11px;color:#6B6B74;text-transform:uppercase">${h}</th>`).join('')}</tr>${days
      .map((d) => `<tr><td style="${td}">${esc(fmtDay(d.work_date))}</td><td style="${td}">${esc(`${d.start_time}–${d.end_time}`)}</td><td style="${td}">${d.break_minutes ? `${d.break_minutes} min` : '—'}</td><td style="${td};font-weight:bold">${esc(fmtHours(d.minutes))}</td><td style="${td}">${esc(`${rateText(d.rate)} ${d.day_note}`)}</td></tr>`)
      .join('')}</table>
    <p><a href="${esc(link)}" style="display:inline-block;background:#D60000;color:#fff;text-decoration:none;font-weight:bold;padding:10px 16px;border-radius:6px">Open ${esc(ref)}</a></p>
    <p style="color:#6B6B74;font-size:12px">Tally Smart Portal</p></div>`;
  return { subject: head.subject, text, html: htmlBody };
}

/** Send an overtime email. Returns sent / failed / not_configured / no_address. Never throws. */
export async function emailOvertime(o: OvertimeRow, days: OvertimeDay[], kind: OvertimeMailKind, pdf: { name: string; bytes: Buffer } | null, log: (e: unknown, m: string) => void): Promise<string> {
  const to = kind === 'decided' ? [o.employee_email].filter(Boolean) : await managerEmails('overtime');
  if (!to.length) return 'no_address';
  if (!mailConfigured()) return 'not_configured';
  try {
    const m = overtimeMail(o, days, kind, `${config.publicUrl}/admin/overtime/${o.id}`);
    await sendMail({ to, ...m, attachments: pdf ? [{ filename: pdf.name, content: pdf.bytes, contentType: 'application/pdf' }] : undefined });
    return 'sent';
  } catch (e) {
    log(e, `Overtime email (${kind}) for ${reference(o.number)} failed`);
    return 'failed';
  }
}

// ------------------------------------------------------------------ Excel report

export const OVERTIME_EXCEL_NAME = 'Tally Smart Portal - Overtime.xlsx';

export async function overtimeWorkbook(): Promise<ExcelJS.Workbook> {
  const reqs = (await query<OvertimeRow>(`SELECT ${LIST_SELECT} ORDER BY o.number DESC`)).rows;
  const days = (
    await query<OvertimeDay & { overtime_id: string }>('SELECT overtime_id, pos, work_date, start_time, end_time, break_minutes, minutes, rate, day_note FROM overtime_days ORDER BY work_date, start_time')
  ).rows;
  const byId = new Map(reqs.map((r) => [r.id, r]));
  const sa = (d: Date) => new Date(d.getTime() + 2 * 3600_000); // Excel has no time zones: South African time
  const day = (d: Date) => new Date(`${isoOf(d)}T00:00:00Z`);
  const link = (id: string) => ({ text: 'Open', hyperlink: `${config.publicUrl}/admin/overtime/${id}` });
  const fill: Record<OvertimeStatus, string> = { in_review: 'FFE0F2FE', accepted: 'FFDCFCE7', denied: 'FFFEE2E2', cancelled: 'FFE4E4E7' };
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
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  };
  const statusCell = (row: ExcelJS.Row, col: number, s: OvertimeStatus) => {
    row.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill[s] } };
    row.getCell(col).font = { bold: true };
  };

  // Summary: accepted hours per employee per month, by rate.
  const sum = wb.addWorksheet('Summary', { views: [{ state: 'frozen', ySplit: 1 }] });
  sum.columns = [
    { header: 'Employee', width: 24 },
    { header: 'Month', width: 10 },
    { header: 'Hours at 1.5x', width: 12 },
    { header: 'Hours at 2x', width: 12 },
    { header: 'Total accepted (hours)', width: 14 },
    { header: 'In review (hours)', width: 12 },
  ];
  const by = new Map<string, { name: string; month: string; r15: number; r2: number; review: number }>();
  for (const d of days) {
    const r = byId.get(d.overtime_id);
    if (!r || (r.status !== 'accepted' && r.status !== 'in_review')) continue;
    const month = isoOf(d.work_date).slice(0, 7);
    const key = `${r.employee_name.toLowerCase()}|${month}`;
    const e = by.get(key) ?? { name: r.employee_name, month, r15: 0, r2: 0, review: 0 };
    if (r.status === 'in_review') e.review += d.minutes;
    else if (d.rate === '2') e.r2 += d.minutes;
    else e.r15 += d.minutes;
    by.set(key, e);
  }
  for (const e of [...by.values()].sort((a, b) => b.month.localeCompare(a.month) || a.name.localeCompare(b.name))) {
    const row = sum.addRow([e.name, e.month, hours(e.r15), hours(e.r2), hours(e.r15 + e.r2), hours(e.review)]);
    row.getCell(5).font = { bold: true };
  }
  styleHead(sum);

  // Every request.
  const ws = wb.addWorksheet('Requests', { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
  ws.columns = [
    { header: 'Reference', width: 11 },
    { header: 'Link', width: 8 },
    { header: 'Employee', width: 22 },
    { header: 'Project / job', width: 28 },
    { header: 'Job no.', width: 14 },
    { header: 'First day', width: 12 },
    { header: 'Last day', width: 12 },
    { header: 'Days', width: 6 },
    { header: 'Hours', width: 8 },
    { header: 'Work to be done', width: 40 },
    { header: 'Submitted', width: 17 },
    { header: 'Status', width: 12 },
    { header: 'Decided by', width: 18 },
    { header: 'Decided', width: 17 },
    { header: 'Manager note', width: 40 },
  ];
  for (const r of reqs) {
    const row = ws.addRow([
      reference(r.number), link(r.id), r.employee_name, r.project, r.job_ref,
      r.first_date ? day(r.first_date) : '', r.last_date ? day(r.last_date) : '', r.day_count ?? 0, hours(r.minutes),
      r.work_done, sa(r.created_at), STATUSES[r.status], r.decided_by_name, r.decided_at ? sa(r.decided_at) : '', r.manager_note,
    ]);
    row.alignment = { vertical: 'top', wrapText: true };
    row.getCell(2).font = { color: { argb: 'FFD60000' }, underline: true };
    statusCell(row, 12, r.status);
  }
  ws.getColumn(6).numFmt = 'yyyy-mm-dd';
  ws.getColumn(7).numFmt = 'yyyy-mm-dd';
  ws.getColumn(11).numFmt = 'yyyy-mm-dd hh:mm';
  ws.getColumn(14).numFmt = 'yyyy-mm-dd hh:mm';
  styleHead(ws);

  // Every day, for timesheets and payroll.
  const dw = wb.addWorksheet('Days', { views: [{ state: 'frozen', ySplit: 1 }] });
  dw.columns = [
    { header: 'Date', width: 12 },
    { header: 'Employee', width: 22 },
    { header: 'Reference', width: 11 },
    { header: 'Project / job', width: 28 },
    { header: 'Start', width: 8 },
    { header: 'End', width: 8 },
    { header: 'Break (min)', width: 9 },
    { header: 'Hours', width: 8 },
    { header: 'Rate', width: 7 },
    { header: 'Day', width: 22 },
    { header: 'Status', width: 12 },
  ];
  for (const d of days) {
    const r = byId.get(d.overtime_id);
    if (!r) continue;
    const row = dw.addRow([day(d.work_date), r.employee_name, reference(r.number), projectText(r), d.start_time, d.end_time, d.break_minutes, hours(d.minutes), rateText(d.rate), d.day_note, STATUSES[r.status]]);
    statusCell(row, 11, r.status);
  }
  dw.getColumn(1).numFmt = 'yyyy-mm-dd';
  styleHead(dw);
  return wb;
}
