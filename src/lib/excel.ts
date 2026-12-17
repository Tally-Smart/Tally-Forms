import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { config } from '../config.js';
import { FORMS } from '../forms/registry.js';
import { companyOf } from '../companies.js';
import { displayValue } from '../forms/validate.js';
import type { FormData, FormDef } from '../forms/types.js';

// One workbook, one sheet per form type, one row per submission.
// Rebuilt from the database after every change so it always matches the records.

export const EXCEL_NAME = 'Tally Smart Portal - Submissions.xlsx';
export const excelPath = () => path.join(config.dataDir, 'excel', EXCEL_NAME);

export interface ExcelRow {
  id: string;
  form_slug: string;
  /** Group company (src/companies.ts). */
  company?: string;
  reference: string;
  created_at: Date;
  data: FormData;
  email_status: string;
  /** Callouts only: the tracker. */
  callout_status?: string | null;
  scheduled_date?: string | null;
  scheduled_time?: string | null;
  technician?: string | null;
}

const CALLOUT_STATUS: Record<string, string> = { new: 'New', acknowledged: 'Acknowledged', in_progress: 'In progress', feedback: 'Feedback required', completed: 'Completed', reminder: 'Reminder set' };

interface Col {
  header: string;
  width: number;
  value: (r: ExcelRow) => ExcelJS.CellValue;
}

function columns(def: FormDef): Col[] {
  const cols: Col[] = [
    { header: 'Reference', width: 18, value: (r) => r.reference },
    { header: 'Group company', width: 16, value: (r) => companyOf(r.company).name },
    {
      header: 'Submitted file',
      width: 16,
      value: (r) => ({ text: 'Open PDF', hyperlink: `${config.publicUrl}/admin/submissions/${r.id}/pdf` }),
    },
    // Excel has no time zones: write South African time (UTC+2, no daylight saving).
    { header: 'Submitted', width: 18, value: (r) => new Date(r.created_at.getTime() + 2 * 3600_000) },
  ];
  for (const f of def.fields) {
    if (f.type === 'signature') {
      cols.push({ header: `${f.label}`, width: 14, value: (r) => (r.data[f.name] ? 'Signed' : '') });
    } else if (f.type === 'date') {
      cols.push({ header: f.label, width: 14, value: (r) => (r.data[f.name] ? new Date(`${r.data[f.name]}T00:00:00Z`) : null) });
    } else if (f.type === 'number') {
      cols.push({ header: f.label, width: 12, value: (r) => (typeof r.data[f.name] === 'number' ? (r.data[f.name] as number) : null) });
    } else {
      cols.push({ header: f.label, width: f.type === 'textarea' ? 50 : 22, value: (r) => displayValue(f.type, r.data[f.name]) });
    }
  }
  for (const c of def.computed ?? []) cols.push({ header: c.label, width: 14, value: (r) => displayValue('computed', r.data[c.name]) });
  if (def.repeat) {
    const rep = def.repeat;
    const items = (r: ExcelRow) => (r.data[rep.name] as Record<string, unknown>[]) ?? [];
    cols.push({ header: `${rep.label} (count)`, width: 12, value: (r) => items(r).length });
    for (const f of rep.fields.filter((x) => x.type !== 'signature')) {
      cols.push({ header: `${rep.label}: ${f.label}`, width: 40, value: (r) => items(r).map((it) => displayValue(f.type, it[f.name]) || '—').join('; ') });
    }
    for (const c of rep.computed ?? []) {
      cols.push({ header: `${rep.label}: ${c.label}`, width: 30, value: (r) => items(r).map((it) => displayValue('computed', it[c.name]) || '—').join('; ') });
    }
  }
  if (def.kind === 'callout') {
    cols.push(
      { header: 'Status', width: 13, value: (r) => CALLOUT_STATUS[r.callout_status ?? ''] ?? '' },
      { header: 'Visit date', width: 14, value: (r) => (r.scheduled_date ? new Date(`${r.scheduled_date}T00:00:00Z`) : null) },
      { header: 'Time', width: 8, value: (r) => r.scheduled_time ?? '' },
      { header: 'Technician', width: 20, value: (r) => r.technician ?? '' },
    );
  }
  cols.push({ header: 'Email', width: 14, value: (r) => r.email_status.replace('_', ' ') });
  return cols;
}

function sheetName(title: string): string {
  return title.replace(/[:\\/?*[\]]/g, '-').slice(0, 31);
}

export function buildWorkbook(rows: ExcelRow[]): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tally Smart Portal';
  wb.created = new Date();
  for (const def of FORMS) {
    const ws = wb.addWorksheet(sheetName(def.title), { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
    const cols = columns(def);
    ws.columns = cols.map((c) => ({ header: c.header, width: c.width }));
    const head = ws.getRow(1);
    head.height = 22;
    head.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E1E21' } };
      cell.alignment = { vertical: 'middle' };
      cell.border = { bottom: { style: 'medium', color: { argb: 'FFD60000' } } };
    });
    for (const r of rows.filter((x) => x.form_slug === def.slug)) {
      const row = ws.addRow(cols.map((c) => c.value(r)));
      row.alignment = { vertical: 'top', wrapText: true };
      const link = row.getCell(3);
      link.font = { color: { argb: 'FFD60000' }, underline: true };
    }
    cols.forEach((c, i) => {
      if (c.header === 'Submitted') ws.getColumn(i + 1).numFmt = 'yyyy-mm-dd hh:mm';
      if (c.header === 'Scheduled for') ws.getColumn(i + 1).numFmt = 'yyyy-mm-dd';
    });
    def.fields.forEach((f) => {
      if (f.type === 'date') ws.getColumn(cols.findIndex((c) => c.header === f.label) + 1).numFmt = 'yyyy-mm-dd';
    });
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  }
  return wb;
}

// Rebuilds are queued so two submissions at once never write the file together. A rebuild that is
// still waiting its turn already covers every change made before it starts (it reads the database
// when it runs), so further requests in the meantime join it instead of queueing another full rebuild.
let chain: Promise<void> = Promise.resolve();
let waiting: Promise<void> | null = null;

export function rebuildExcel(load: () => Promise<ExcelRow[]>, log: (e: unknown) => void): Promise<void> {
  if (waiting) return waiting;
  const next = chain
    .then(async () => {
      waiting = null; // started: changes from now on need another rebuild
      const wb = buildWorkbook(await load());
      const file = excelPath();
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await wb.xlsx.writeFile(tmp);
      await fs.rename(tmp, file);
    })
    .catch(log);
  waiting = next;
  chain = next;
  return next;
}
