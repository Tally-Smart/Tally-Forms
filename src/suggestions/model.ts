import ExcelJS from 'exceljs';
import { z } from 'zod';
import { config } from '../config.js';
import { one, query, tx } from '../db.js';
import { FORMS } from '../forms/registry.js';

// Suggestions are a backend-only "third form": signed-in colleagues suggest a new form or a change
// to an existing one, with screenshots. The developer (one user) tracks each one to a final status.

export const KINDS = { new_form: 'New form idea', change: 'Change to an existing form' } as const;
export type Kind = keyof typeof KINDS;

export const PRIORITIES = ['Low', 'Medium', 'High'] as const;

export const STATUSES = {
  new: 'New',
  under_review: 'Under review',
  planned: 'Planned',
  in_progress: 'In progress',
  implemented: 'Implemented',
  declined: 'Declined',
} as const;
export type Status = keyof typeof STATUSES;
export const OPEN_STATUSES: Status[] = ['new', 'under_review', 'planned', 'in_progress'];

/** Pill colour for each status (classes from admin.css). */
export const STATUS_TONE: Record<Status, string> = {
  new: 'new',
  under_review: 'wait',
  planned: 'wait',
  in_progress: 'warn',
  implemented: 'ok',
  declined: 'bad',
};

/** What a "change" suggestion can be about: every form, plus the backend and this page. */
export function changeTargets(): string[] {
  return [...FORMS.map((f) => f.title), 'Suggestions', 'Backend (general)'];
}

export const MAX_SCREENSHOTS = 6;
export const MAX_SCREENSHOT_BYTES = 3_000_000;

export const reference = (n: number) => `SG-${String(n).padStart(3, '0')}`;

export interface Screenshot {
  name: string;
  mime: string;
  bytes: Buffer;
}

/** Read a data: URL and accept it only if the bytes really are a PNG, JPEG, WebP or GIF (never SVG). */
export function decodeScreenshot(name: string, dataUrl: string): Screenshot | string {
  const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) return `${name} is not an image`;
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > MAX_SCREENSHOT_BYTES) return `${name} is too large (at most ${MAX_SCREENSHOT_BYTES / 1_000_000} MB)`;
  const sig = (s: number[], at = 0) => s.every((b, i) => bytes[at + i] === b);
  const mime = sig([0x89, 0x50, 0x4e, 0x47])
    ? 'image/png'
    : sig([0xff, 0xd8, 0xff])
      ? 'image/jpeg'
      : sig([0x52, 0x49, 0x46, 0x46]) && sig([0x57, 0x45, 0x42, 0x50], 8)
        ? 'image/webp'
        : sig([0x47, 0x49, 0x46, 0x38])
          ? 'image/gif'
          : '';
  if (!mime) return `${name} is not a PNG, JPEG, WebP or GIF image`;
  return { name: name.replace(/[^\w .()-]/g, '_').slice(0, 80) || 'screenshot', mime, bytes };
}

export const newSuggestionSchema = z
  .object({
    kind: z.enum(Object.keys(KINDS) as [Kind, ...Kind[]], { message: 'Choose New form idea or Change to an existing form' }),
    form_name: z.string().trim().max(100).optional().default(''),
    title: z.string().trim().min(3, 'needs at least 3 characters').max(150),
    description: z.string().trim().min(10, 'needs a few words (at least 10 characters)').max(10_000),
    priority: z.enum(PRIORITIES, { message: 'Choose Low, Medium or High' }),
    screenshots: z
      .array(z.object({ name: z.string().max(200).default('screenshot'), data: z.string() }))
      .max(MAX_SCREENSHOTS, `at most ${MAX_SCREENSHOTS} screenshots`)
      .optional()
      .default([]),
  })
  .refine((v) => v.kind !== 'change' || changeTargets().includes(v.form_name), { message: 'Choose which form the change is for', path: ['form_name'] });

export const statusSchema = z.object({
  status: z.enum(Object.keys(STATUSES) as [Status, ...Status[]]),
  note: z.string().trim().max(5000).optional(),
  released_in: z.string().trim().max(30).optional(),
});

export interface SuggestionRow {
  id: string;
  number: number;
  kind: Kind;
  form_name: string | null;
  title: string;
  description: string;
  priority: (typeof PRIORITIES)[number];
  status: Status;
  developer_note: string;
  released_in: string;
  submitted_by: string | null;
  submitted_by_name: string;
  created_at: Date;
  updated_at: Date;
  status_changed_at: Date;
  files?: number;
}

export async function getSuggestion(id: string): Promise<SuggestionRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one<SuggestionRow>('SELECT * FROM suggestions WHERE id = $1', [id]);
}

export async function createSuggestion(
  input: z.infer<typeof newSuggestionSchema>,
  shots: Screenshot[],
  user: { id: string; name: string },
): Promise<SuggestionRow> {
  return tx(async (c) => {
    const s = (
      await c.query<SuggestionRow>(
        `INSERT INTO suggestions (kind, form_name, title, description, priority, submitted_by, submitted_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [input.kind, input.kind === 'change' ? input.form_name : null, input.title, input.description, input.priority, user.id, user.name],
      )
    ).rows[0];
    for (const [i, f] of shots.entries()) {
      await c.query('INSERT INTO suggestion_files (suggestion_id, position, name, mime, bytes) VALUES ($1, $2, $3, $4, $5)', [s.id, i + 1, f.name, f.mime, f.bytes]);
    }
    await c.query(`INSERT INTO suggestion_events (suggestion_id, user_name, status, note) VALUES ($1, $2, 'new', 'Suggested')`, [s.id, user.name]);
    return s;
  });
}

/** The developer sets the status, a note for the submitter and (optionally) the version it shipped in. */
export async function updateStatus(s: SuggestionRow, next: z.infer<typeof statusSchema>, userName: string): Promise<SuggestionRow> {
  const note = next.note ?? s.developer_note;
  const released = next.released_in ?? s.released_in;
  return tx(async (c) => {
    const row = (
      await c.query<SuggestionRow>(
        `UPDATE suggestions SET status = $2, developer_note = $3, released_in = $4, updated_at = now(),
                status_changed_at = CASE WHEN status <> $2 THEN now() ELSE status_changed_at END
          WHERE id = $1 RETURNING *`,
        [s.id, next.status, note, released],
      )
    ).rows[0];
    await c.query('INSERT INTO suggestion_events (suggestion_id, user_name, status, note, released_in) VALUES ($1, $2, $3, $4, $5)', [
      s.id, userName, next.status, note === s.developer_note ? '' : note, released === s.released_in ? '' : released,
    ]);
    return row;
  });
}

/** Make this user the developer (and nobody else). */
export async function setDeveloper(userId: string): Promise<void> {
  await tx(async (c) => {
    await c.query('UPDATE users SET is_developer = false WHERE is_developer AND id <> $1', [userId]);
    await c.query('UPDATE users SET is_developer = true WHERE id = $1', [userId]);
  });
}

/** If nobody is the developer yet, give the role to DEVELOPER_EMAIL's account (when it exists). */
export async function ensureDeveloper(log?: (m: string) => void): Promise<void> {
  if (await one('SELECT 1 FROM users WHERE is_developer')) return;
  const email = config.developerEmail;
  if (!email) return;
  const u = await one<{ id: string; name: string }>('SELECT id, name FROM users WHERE email = $1 AND active', [email]);
  if (!u) {
    log?.(`No developer yet: no active user with DEVELOPER_EMAIL ${email}.`);
    return;
  }
  await setDeveloper(u.id);
  await query(`INSERT INTO audit_log (user_name, action, summary) VALUES ('System', 'user.developer', $1)`, [`Made ${u.name} (${email}) the developer`]);
  log?.(`${u.name} (${email}) is the developer for suggestions.`);
}

// ------------------------------------------------------------------ Excel

export const SUGGESTIONS_EXCEL_NAME = 'Tally Smart Portal - Suggestions.xlsx';

export async function suggestionsWorkbook(): Promise<ExcelJS.Workbook> {
  const rows = (
    await query<SuggestionRow>(
      `SELECT s.*, (SELECT count(*)::int FROM suggestion_files f WHERE f.suggestion_id = s.id) AS files
         FROM suggestions s ORDER BY s.number`,
    )
  ).rows;
  const sa = (d: Date) => new Date(d.getTime() + 2 * 3600_000); // Excel has no time zones: South African time
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tally Smart Portal';
  wb.created = new Date();
  const ws = wb.addWorksheet('Suggestions', { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
  ws.columns = [
    { header: 'Reference', width: 11 },
    { header: 'Link', width: 10 },
    { header: 'Submitted', width: 17 },
    { header: 'Submitted by', width: 20 },
    { header: 'Type', width: 24 },
    { header: 'Form', width: 22 },
    { header: 'Title', width: 36 },
    { header: 'Description', width: 60 },
    { header: 'Priority', width: 10 },
    { header: 'Screenshots', width: 12 },
    { header: 'Status', width: 14 },
    { header: 'Status changed', width: 17 },
    { header: 'Released in', width: 12 },
    { header: 'Developer note', width: 50 },
  ];
  const head = ws.getRow(1);
  head.height = 22;
  head.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E1E21' } };
    cell.alignment = { vertical: 'middle' };
    cell.border = { bottom: { style: 'medium', color: { argb: 'FFD60000' } } };
  });
  const fill: Record<Status, string> = {
    new: 'FFE4E4E7', under_review: 'FFE0F2FE', planned: 'FFE0F2FE', in_progress: 'FFFEF3C7', implemented: 'FFDCFCE7', declined: 'FFFEE2E2',
  };
  for (const r of rows) {
    const row = ws.addRow([
      reference(r.number),
      { text: 'Open', hyperlink: `${config.publicUrl}/admin/suggestions/${r.id}` },
      sa(r.created_at),
      r.submitted_by_name,
      KINDS[r.kind],
      r.form_name ?? '',
      r.title,
      r.description,
      r.priority,
      r.files ?? 0,
      STATUSES[r.status],
      sa(r.status_changed_at),
      r.released_in,
      r.developer_note,
    ]);
    row.alignment = { vertical: 'top', wrapText: true };
    row.getCell(2).font = { color: { argb: 'FFD60000' }, underline: true };
    row.getCell(11).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill[r.status] } };
    row.getCell(11).font = { bold: true };
  }
  ws.getColumn(3).numFmt = 'yyyy-mm-dd hh:mm';
  ws.getColumn(12).numFmt = 'yyyy-mm-dd hh:mm';
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  return wb;
}
