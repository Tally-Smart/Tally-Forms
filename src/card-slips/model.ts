import ExcelJS from 'exceljs';
import { config } from '../config.js';
import { one, query, tx } from '../db.js';
import { todaySA, validIsoDate, addDays } from '../leave/model.js';

// Credit card slips: employees who hold a company credit card log each purchase in the Employee portal,
// with photos of the invoice and the card machine slip. The manager says who holds a card (and its last
// 4 digits). Each employee sees only their own slips; the manager sees everyone's, can filter, sort and
// export them to Excel, and ticks each one off as checked against the card statement. No emails are sent.

export const reference = (n: number) => `CS-${String(n).padStart(3, '0')}`;

export const KINDS = { fuel: 'Fuel', other: 'Other products / items' } as const;
export type SlipKind = keyof typeof KINDS;

/** Files per slip: invoice and card machine slip, each a photo or a PDF. */
export const MAX_FILES_EACH = 4;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_PDF_BYTES = 5 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 11 * 1024 * 1024;
/** How far back a purchase can be logged. */
export const BACK_DAYS = 365;
export const MAX_CARDS = 4;

export interface SlipRow {
  id: string;
  number: number;
  user_id: string | null;
  employee_name: string;
  employee_email: string;
  card_last4: string;
  tx_date: string;
  job_ref: string;
  project: string;
  amount_cents: number;
  supplier: string;
  kind: SlipKind;
  vehicle: string;
  odo: number | null;
  items: string;
  no_card_slip: boolean;
  checked: boolean;
  checked_by_name: string;
  checked_at: Date | null;
  created_at: Date;
  file_count?: number;
}

export interface SlipFile {
  id: string;
  slip_id: string;
  kind: 'invoice' | 'slip';
  pos: number;
  name: string;
  mime: string;
  size: number;
}

export interface NewFile {
  kind: 'invoice' | 'slip';
  name: string;
  mime: string;
  bytes: Buffer;
}

// ------------------------------------------------------------------ formatting

/** "R 1 176.10" (South African style, space between thousands). */
export function fmtRand(cents: number): string {
  const neg = cents < 0;
  const c = Math.abs(Math.round(cents));
  const whole = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}R ${whole}.${String(c % 100).padStart(2, '0')}`;
}

export const cardText = (last4: string) => `•••• ${last4}`;

/** "R176,10", "1 176.10", "R 2,500.00", "99" → cents. Null if it isn't a money amount. */
export function parseRand(input: unknown): number | null {
  let s = String(input ?? '').replace(/^\s*R\s*/i, '').replace(/[\s ]/g, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.replace(/,/g, '');
  else if (s.includes(',')) {
    // One comma followed by 1-2 digits is a decimal comma (R176,10); otherwise commas group thousands.
    s = /^\d+,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  return Number(w) * 100 + Number(f.padEnd(2, '0'));
}

/** "5040, 1234" → ['5040', '1234']; null if any is not 4 digits. */
export function parseCards(input: unknown): string[] | null {
  const parts = String(input ?? '').split(/[\s,;/]+/).map((p) => p.replace(/\D/g, '')).filter(Boolean);
  if (parts.some((p) => p.length !== 4)) return null;
  return [...new Set(parts)].slice(0, MAX_CARDS);
}

/** The card boxes of one employee on the Card holders form (cards_<id>_0 … _3): null if one isn't 4 digits. */
export function cardsFromForm(body: Record<string, unknown>, userId: string): string[] | null {
  const out: string[] = [];
  for (let i = 0; i < MAX_CARDS; i++) {
    const v = String(body[`cards_${userId}_${i}`] ?? '').replace(/[\s•.]/g, '');
    if (!v) continue;
    if (!/^\d{4}$/.test(v)) return null;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** Card → the employees who hold it (a card can be shared). */
export function cardUsers(holders: { id: string; name: string; cards: string[] | null }[]): Map<string, { id: string; name: string }[]> {
  const m = new Map<string, { id: string; name: string }[]>();
  for (const h of holders) for (const c of h.cards ?? []) m.set(c, [...(m.get(c) ?? []), { id: h.id, name: h.name }]);
  return m;
}

// ------------------------------------------------------------------ files

/** What a file really is from its first bytes: JPEG, PNG, WebP or PDF. */
export function sniffFile(b: Buffer): { mime: string; ext: string } | null {
  if (b.length < 12) return null;
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

function cleanName(name: unknown, ext: string, fallback: string): string {
  const n = String(name ?? '').replace(/[\\/\r\n"<>]/g, '').trim().slice(0, 120) || `${fallback}.${ext}`;
  return new RegExp(`\\.${ext}$`, 'i').test(n) ? n : `${n.replace(/\.[a-z0-9]{1,5}$/i, '')}.${ext}`;
}

/** Read one file sent as { name, data: 'data:...;base64,...' }. */
export function readFile(f: unknown, kind: 'invoice' | 'slip', label: string): NewFile | string {
  const o = (f && typeof f === 'object' ? f : {}) as { name?: unknown; data?: unknown };
  const m = /^data:[\w.+/-]+;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(o.data ?? ''));
  if (!m) return `${label}: a file could not be read`;
  const bytes = Buffer.from(m[1], 'base64');
  const t = sniffFile(bytes);
  if (!t) return `${label}: only photos (JPEG, PNG, WebP) or PDF files`;
  if (t.mime === 'application/pdf' ? bytes.length > MAX_PDF_BYTES : bytes.length > MAX_IMAGE_BYTES) return `${label}: a file is too large (${t.mime === 'application/pdf' ? '5' : '4'} MB at most)`;
  return { kind, name: cleanName(o.name, t.ext, kind === 'invoice' ? 'Invoice' : 'Card slip'), mime: t.mime, bytes };
}

// ------------------------------------------------------------------ input

export interface SlipInput {
  card_last4: string;
  tx_date: string;
  job_ref: string;
  project: string;
  amount_cents: number;
  supplier: string;
  kind: SlipKind;
  vehicle: string;
  odo: number | null;
  items: string;
  no_card_slip: boolean;
  files: NewFile[];
}

const text = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max + 1);
const longText = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max + 1);

/** Check a new slip. Returns the clean values, or the problems as sentences. */
export function cleanSlip(body: unknown, cards: string[], today = todaySA()): { slip: SlipInput } | { errors: string[] } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const card = String(b.card_last4 ?? '').replace(/\D/g, '');
  if (!/^\d{4}$/.test(card)) errors.push('Give the last 4 digits of the card used');
  else if (cards.length && !cards.includes(card)) errors.push('Choose one of your company cards');
  const date = String(b.tx_date ?? '').trim();
  if (!validIsoDate(date)) errors.push('Give the date of the transaction');
  else if (date > today) errors.push('The transaction date can’t be in the future');
  else if (date < addDays(today, -BACK_DAYS)) errors.push('The transaction is more than a year ago');
  const job = text(b.job_ref, 60);
  if (job.length < 2) errors.push('Give the TALQ / TS number');
  else if (job.length > 60) errors.push('The TALQ / TS number is too long');
  const project = text(b.project, 200);
  if (project.length < 2) errors.push('Give the project name');
  else if (project.length > 200) errors.push('The project name is too long');
  const cents = parseRand(b.amount);
  if (cents === null || cents <= 0) errors.push('Give the Rand value incl. VAT, e.g. 176.10');
  else if (cents > 100_000_000) errors.push('The amount looks too large');
  const supplier = text(b.supplier, 200);
  if (supplier.length < 2) errors.push('Give the supplier');
  else if (supplier.length > 200) errors.push('The supplier name is too long');
  const kind = String(b.kind ?? '') as SlipKind;
  if (!(kind in KINDS)) errors.push('Choose fuel or other products / items');
  const vehicle = text(b.vehicle, 120);
  const odoRaw = String(b.odo ?? '').replace(/[\s,]/g, '');
  let odo: number | null = null;
  const items = longText(b.items, 2000);
  if (kind === 'fuel') {
    if (vehicle.length < 2) errors.push('Fuel: give the make of the vehicle (and registration)');
    if (!/^\d{1,7}$/.test(odoRaw)) errors.push('Fuel: give the ODO reading in km');
    else odo = Number(odoRaw);
  } else if (kind === 'other' && items.length < 2) errors.push('Say what you bought or booked');
  if (vehicle.length > 120) errors.push('The vehicle is too long');
  if (items.length > 2000) errors.push('The description is too long');
  const noSlip = b.no_card_slip === true || b.no_card_slip === 'on' || b.no_card_slip === 'true';

  const files: NewFile[] = [];
  for (const [k, label] of [['invoice', 'Invoice'], ['slip', 'Card machine slip']] as const) {
    const list = Array.isArray(b[k === 'invoice' ? 'invoice_files' : 'slip_files']) ? (b[k === 'invoice' ? 'invoice_files' : 'slip_files'] as unknown[]) : [];
    if (list.length > MAX_FILES_EACH) errors.push(`${label}: ${MAX_FILES_EACH} files at most`);
    if (!list.length && (k === 'invoice' || !noSlip)) errors.push(`Add a photo of the ${label.toLowerCase()}`);
    for (const f of list.slice(0, MAX_FILES_EACH)) {
      const r = readFile(f, k, label);
      if (typeof r === 'string') errors.push(r);
      else files.push(r);
    }
  }
  if (files.reduce((s, f) => s + f.bytes.length, 0) > MAX_TOTAL_BYTES) errors.push('The photos are too large together. Use fewer or smaller files.');
  if (errors.length) return { errors };
  return {
    slip: { card_last4: card, tx_date: date, job_ref: job, project, amount_cents: cents!, supplier, kind, vehicle: kind === 'fuel' ? vehicle : '', odo: kind === 'fuel' ? odo : null, items, no_card_slip: noSlip, files },
  };
}

// ------------------------------------------------------------------ card holders

export async function cardsOf(userId: string): Promise<string[] | null> {
  const r = await one<{ cards: string[] }>('SELECT cards FROM card_holders WHERE user_id = $1', [userId]);
  return r ? r.cards : null;
}

export interface HolderRow {
  id: string;
  name: string;
  job_title: string;
  role: string;
  cards: string[] | null;
}

/** Every active staff member (not subcontractors), with their cards if they hold one. */
export async function staffWithCards(): Promise<HolderRow[]> {
  return (
    await query<HolderRow>(
      `SELECT u.id, u.name, u.job_title, u.role, h.cards FROM users u LEFT JOIN card_holders h ON h.user_id = u.id
        WHERE u.active AND u.role <> 'technician' ORDER BY (h.user_id IS NULL), u.name`,
    )
  ).rows;
}

export async function setHolder(userId: string, cards: string[] | null, by: string): Promise<void> {
  if (cards === null) await query('DELETE FROM card_holders WHERE user_id = $1', [userId]);
  else
    await query(
      `INSERT INTO card_holders (user_id, cards, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET cards = EXCLUDED.cards, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [userId, cards, by],
    );
}

// ------------------------------------------------------------------ slips

const COLS = `s.*, (SELECT count(*)::int FROM card_slip_files f WHERE f.slip_id = s.id) AS file_count`;

export async function createSlip(input: SlipInput, user: { id: string; name: string; email: string }): Promise<SlipRow> {
  return tx(async (c) => {
    const s = (
      await query<SlipRow>(
        `INSERT INTO card_slips (user_id, employee_name, employee_email, card_last4, tx_date, job_ref, project, amount_cents, supplier, kind, vehicle, odo, items, no_card_slip)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
        [user.id, user.name, user.email, input.card_last4, input.tx_date, input.job_ref, input.project, input.amount_cents, input.supplier, input.kind, input.vehicle, input.odo, input.items, input.no_card_slip],
        c,
      )
    ).rows[0];
    const pos = { invoice: 0, slip: 0 };
    for (const f of input.files) {
      await query('INSERT INTO card_slip_files (slip_id, kind, pos, name, mime, size, bytes) VALUES ($1, $2, $3, $4, $5, $6, $7)', [s.id, f.kind, pos[f.kind]++, f.name, f.mime, f.bytes.length, f.bytes], c);
    }
    return { ...s, file_count: input.files.length };
  });
}

export async function getSlip(id: string): Promise<SlipRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one<SlipRow>(`SELECT ${COLS} FROM card_slips s WHERE s.id = $1`, [id]);
}

export async function slipFiles(id: string): Promise<SlipFile[]> {
  return (await query<SlipFile>('SELECT id, slip_id, kind, pos, name, mime, size FROM card_slip_files WHERE slip_id = $1 ORDER BY kind, pos', [id])).rows;
}

export async function getFile(id: string): Promise<(SlipFile & { bytes: Buffer }) | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one('SELECT id, slip_id, kind, pos, name, mime, size, bytes FROM card_slip_files WHERE id = $1', [id]);
}

export async function setChecked(id: string, checked: boolean, by: string): Promise<void> {
  await query('UPDATE card_slips SET checked = $2, checked_by_name = CASE WHEN $2 THEN $3 ELSE \'\' END, checked_at = CASE WHEN $2 THEN now() END WHERE id = $1', [id, checked, by]);
}

export async function deleteSlip(id: string): Promise<void> {
  await query('DELETE FROM card_slips WHERE id = $1', [id]);
}

// ------------------------------------------------------------------ filter and sort (manager list + Excel)

export const SORTS = {
  newest: { label: 'Transaction date, newest first', sql: 's.tx_date DESC, s.number DESC' },
  oldest: { label: 'Transaction date, oldest first', sql: 's.tx_date ASC, s.number ASC' },
  amount_high: { label: 'Amount, highest first', sql: 's.amount_cents DESC, s.tx_date DESC' },
  amount_low: { label: 'Amount, lowest first', sql: 's.amount_cents ASC, s.tx_date DESC' },
  employee: { label: 'Employee A–Z', sql: 'lower(s.employee_name), s.tx_date DESC' },
  supplier: { label: 'Supplier A–Z', sql: 'lower(s.supplier), s.tx_date DESC' },
  project: { label: 'Project A–Z', sql: 'lower(s.project), s.tx_date DESC' },
  submitted: { label: 'Submitted, newest first', sql: 's.created_at DESC' },
} as const;
export type SortKey = keyof typeof SORTS;

export const CHECKED_FILTERS = { no: 'Not checked yet', yes: 'Checked' } as const;

export interface SlipFilter {
  q: string;
  employee: string;
  card: string;
  kind: string;
  checked: string;
  from: string;
  to: string;
  sort: SortKey;
}

export function readFilter(qs: Record<string, unknown>): SlipFilter {
  const s = (k: string, max = 100) => String(qs[k] ?? '').trim().slice(0, max);
  const sort = s('sort') in SORTS ? (s('sort') as SortKey) : 'newest';
  return {
    q: s('q'),
    employee: /^[0-9a-f-]{36}$/i.test(s('employee')) ? s('employee') : '',
    card: /^\d{4}$/.test(s('card')) ? s('card') : '',
    kind: s('kind') in KINDS ? s('kind') : '',
    checked: s('checked') in CHECKED_FILTERS ? s('checked') : '',
    from: validIsoDate(s('from')) ? s('from') : '',
    to: validIsoDate(s('to')) ? s('to') : '',
    sort,
  };
}

/** The WHERE clause and parameters for a filter. `extra` adds conditions first (e.g. one user's own slips). */
export function filterSql(f: SlipFilter, extra: { userId?: string } = {}): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const where: string[] = ['true'];
  const add = (sql: (n: number) => string, v: unknown) => {
    params.push(v);
    where.push(sql(params.length));
  };
  if (extra.userId) add((n) => `s.user_id = $${n}`, extra.userId);
  if (f.employee) add((n) => `s.user_id = $${n}`, f.employee);
  if (f.card) add((n) => `s.card_last4 = $${n}`, f.card);
  if (f.kind) add((n) => `s.kind = $${n}`, f.kind);
  if (f.checked) where.push(f.checked === 'yes' ? 's.checked' : 'NOT s.checked');
  if (f.from) add((n) => `s.tx_date >= $${n}::date`, f.from);
  if (f.to) add((n) => `s.tx_date <= $${n}::date`, f.to);
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
  if (words.length)
    add(
      (n) => `lower(concat_ws(' ', 'cs-' || lpad(s.number::text, 3, '0'), s.employee_name, s.card_last4, s.job_ref, s.project, s.supplier, s.vehicle, s.items)) ILIKE ALL ($${n}::text[])`,
      words,
    );
  return { where: where.join(' AND '), params };
}

export async function listSlips(f: SlipFilter, opts: { userId?: string; limit?: number; offset?: number } = {}): Promise<{ rows: SlipRow[]; total: number; sum: number }> {
  const { where, params } = filterSql(f, { userId: opts.userId });
  const t = (await query<{ n: number; sum: string }>(`SELECT count(*)::int AS n, coalesce(sum(amount_cents), 0)::bigint AS sum FROM card_slips s WHERE ${where}`, params)).rows[0];
  const lim = opts.limit ? ` LIMIT ${Math.max(1, Math.floor(opts.limit))} OFFSET ${Math.max(0, Math.floor(opts.offset ?? 0))}` : '';
  const rows = (await query<SlipRow>(`SELECT ${COLS} FROM card_slips s WHERE ${where} ORDER BY ${SORTS[f.sort].sql}${lim}`, params)).rows;
  return { rows, total: t.n, sum: Number(t.sum) };
}

// ------------------------------------------------------------------ Excel

export const excelName = (today = todaySA()) => `Tally Portal - Credit card slips ${today}.xlsx`;

export function slipsWorkbook(rows: SlipRow[], filterNote: string): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tally Portal';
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
  const day = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  const sa = (d: Date) => new Date(d.getTime() + 2 * 3600_000); // Excel has no time zones: South African time
  const RAND = '"R" #,##0.00';

  const ws = wb.addWorksheet('Slips', { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
  ws.columns = [
    { header: 'Reference', width: 10 },
    { header: 'Open', width: 8 },
    { header: 'Employee', width: 22 },
    { header: 'Card used', width: 10 },
    { header: 'Date of transaction', width: 13 },
    { header: 'TALQ / TS number', width: 14 },
    { header: 'Project name', width: 26 },
    { header: 'Rand value incl. VAT', width: 14 },
    { header: 'Supplier', width: 24 },
    { header: 'Type', width: 12 },
    { header: 'Vehicle', width: 20 },
    { header: 'ODO reading (km)', width: 12 },
    { header: 'Products / items', width: 40 },
    { header: 'Files', width: 7 },
    { header: 'Checked', width: 9 },
    { header: 'Checked by', width: 18 },
    { header: 'Submitted', width: 17 },
  ];
  for (const s of rows) {
    const row = ws.addRow([
      reference(s.number),
      { text: 'Open', hyperlink: `${config.publicUrl}/admin/credit-cards/${s.id}` },
      s.employee_name,
      `…${s.card_last4}`,
      day(s.tx_date),
      s.job_ref,
      s.project,
      s.amount_cents / 100,
      s.supplier,
      s.kind === 'fuel' ? 'Fuel' : 'Other',
      s.vehicle,
      s.odo,
      s.items,
      s.file_count ?? 0,
      s.checked ? 'Yes' : 'No',
      s.checked_by_name,
      sa(s.created_at),
    ]);
    row.alignment = { vertical: 'top', wrapText: true };
    row.getCell(2).font = { color: { argb: 'FFD60000' }, underline: true };
  }
  const total = ws.addRow(['Total', '', `${rows.length} slip${rows.length === 1 ? '' : 's'}`, '', null, '', '', rows.reduce((t, s) => t + s.amount_cents, 0) / 100]);
  total.font = { bold: true };
  ws.getColumn(5).numFmt = 'yyyy-mm-dd';
  ws.getColumn(8).numFmt = RAND;
  ws.getColumn(17).numFmt = 'yyyy-mm-dd hh:mm';
  styleHead(ws);

  // Summary: total per employee per month (transaction month).
  const sum = wb.addWorksheet('Per employee per month', { views: [{ state: 'frozen', ySplit: 1 }] });
  sum.columns = [
    { header: 'Employee', width: 24 },
    { header: 'Month', width: 10 },
    { header: 'Slips', width: 8 },
    { header: 'Fuel (R)', width: 14 },
    { header: 'Other (R)', width: 14 },
    { header: 'Total (R)', width: 14 },
  ];
  const by = new Map<string, { name: string; month: string; n: number; fuel: number; other: number }>();
  for (const s of rows) {
    const month = s.tx_date.slice(0, 7);
    const key = `${s.employee_name.toLowerCase()}|${month}`;
    const e = by.get(key) ?? { name: s.employee_name, month, n: 0, fuel: 0, other: 0 };
    e.n++;
    if (s.kind === 'fuel') e.fuel += s.amount_cents;
    else e.other += s.amount_cents;
    by.set(key, e);
  }
  for (const e of [...by.values()].sort((a, b) => b.month.localeCompare(a.month) || a.name.localeCompare(b.name))) {
    const r = sum.addRow([e.name, e.month, e.n, e.fuel / 100, e.other / 100, (e.fuel + e.other) / 100]);
    r.getCell(6).font = { bold: true };
  }
  [4, 5, 6].forEach((c) => (sum.getColumn(c).numFmt = RAND));
  styleHead(sum);

  const info = wb.addWorksheet('About');
  info.columns = [{ width: 100 }];
  info.addRow([`Tally Portal credit card slips, exported ${todaySA()}.`]);
  info.addRow([filterNote ? `Filter: ${filterNote}` : 'All slips (no filter).']);
  info.addRow(['Photos of each invoice and card slip are on the slip page: use the Open link.']);
  return wb;
}
