import { z } from 'zod';
import { config } from '../config.js';
import { one, query, tx } from '../db.js';
import { esc } from '../lib/html.js';
import { mailConfigured, sendMail } from '../lib/mailer.js';
import { managerEmails } from '../leave/model.js';

// Suggestion box: an Employee portal form for signed-in staff (not technicians). Only the manager (and the
// developer, while they have manager rights) sees the suggestions, and can comment back to the employee.
// "Send anonymously" hides the sender's name from the manager everywhere: pages, emails and the audit log.
// The sender is still stored so that they can see their suggestion and the comments in their own portal.

export const reference = (n: number) => `SB-${String(n).padStart(3, '0')}`;

export const CATEGORIES = {
  workplace: 'Workplace & office',
  safety: 'Health & safety',
  process: 'How we work',
  tools: 'Tools & equipment',
  clients: 'Clients & service',
  people: 'People & culture',
  other: 'Other',
} as const;
export type Category = keyof typeof CATEGORIES;

export const STATUSES = {
  new: 'New',
  considering: 'Under consideration',
  planned: 'Planned',
  done: 'Done',
  declined: 'Not taken further',
} as const;
export type BoxStatus = keyof typeof STATUSES;
export const STATUS_TONE: Record<string, string> = { new: 'warn', considering: 'wait', planned: 'wait', done: 'ok', declined: '' };

export const ANONYMOUS = 'Anonymous';

const text = (max: number, msg: string) => z.string().trim().min(1, msg).max(max);

export const newSuggestionSchema = z.object({
  category: z.enum(Object.keys(CATEGORIES) as [Category, ...Category[]], { message: 'Pick what it is about' }),
  title: text(150, 'Give your suggestion a short title'),
  body: text(5000, 'Write your suggestion'),
  anonymous: z.union([z.boolean(), z.string()]).optional().transform((v) => v === true || v === 'on' || v === 'true'),
});

export const commentSchema = z
  .object({
    status: z.enum(Object.keys(STATUSES) as [BoxStatus, ...BoxStatus[]], { message: 'Pick a status' }),
    body: z.string().trim().max(3000).default(''),
  });

export interface BoxRow {
  id: string;
  number: number;
  user_id: string | null;
  employee_name: string;
  employee_email: string;
  anonymous: boolean;
  category: Category;
  title: string;
  body: string;
  status: BoxStatus;
  seen_at: Date | null;
  created_at: Date;
  updated_at: Date;
  comment_count?: number;
  last_comment_at?: Date | null;
}

export interface BoxComment {
  id: number;
  author_name: string;
  body: string;
  status: BoxStatus | null;
  created_at: Date;
}

export const LIST_SELECT = `s.*, (SELECT count(*)::int FROM box_comments c WHERE c.suggestion_id = s.id AND c.body <> '') AS comment_count,
  (SELECT max(c.created_at) FROM box_comments c WHERE c.suggestion_id = s.id) AS last_comment_at FROM box_suggestions s`;

/** The name the manager sees. */
export const senderName = (s: Pick<BoxRow, 'anonymous' | 'employee_name'>) => (s.anonymous ? ANONYMOUS : s.employee_name);

export async function getSuggestion(id: string): Promise<BoxRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one<BoxRow>(`SELECT ${LIST_SELECT} WHERE s.id = $1`, [id]);
}

export async function comments(id: string): Promise<BoxComment[]> {
  return (await query<BoxComment>('SELECT * FROM box_comments WHERE suggestion_id = $1 ORDER BY created_at, id', [id])).rows;
}

export async function createSuggestion(input: z.infer<typeof newSuggestionSchema>, user: { id: string; name: string; email: string }): Promise<BoxRow> {
  const row = (
    await query<{ id: string }>(
      `INSERT INTO box_suggestions (user_id, employee_name, employee_email, anonymous, category, title, body) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [user.id, user.name, user.email, input.anonymous, input.category, input.title, input.body],
    )
  ).rows[0];
  return (await getSuggestion(row.id))!;
}

/** The manager comments and/or moves the status. Returns the new row and whether anything was said. */
export async function addComment(s: BoxRow, input: z.infer<typeof commentSchema>, managerName: string): Promise<{ row: BoxRow; changed: boolean }> {
  const statusChanged = input.status !== s.status;
  if (!statusChanged && !input.body) return { row: s, changed: false };
  await tx(async (c) => {
    await c.query('INSERT INTO box_comments (suggestion_id, author_name, body, status) VALUES ($1, $2, $3, $4)', [s.id, managerName, input.body, statusChanged ? input.status : null]);
    await c.query('UPDATE box_suggestions SET status = $2, seen_at = coalesce(seen_at, now()), updated_at = now() WHERE id = $1', [s.id, input.status]);
  });
  return { row: (await getSuggestion(s.id))!, changed: true };
}

export async function markSeen(id: string): Promise<void> {
  await query('UPDATE box_suggestions SET seen_at = now() WHERE id = $1 AND seen_at IS NULL', [id]);
}

/** Counts for the Manager portal card. */
export async function boxCounts(): Promise<{ total: number; unseen: number; open: number }> {
  return (
    await query<{ total: number; unseen: number; open: number }>(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE seen_at IS NULL)::int AS unseen,
              count(*) FILTER (WHERE status IN ('new', 'considering', 'planned'))::int AS open FROM box_suggestions`,
    )
  ).rows[0];
}

// ------------------------------------------------------------------ emails

export type BoxMailKind = 'new' | 'comment';

/** The email for each step. Exported for tests. A new anonymous suggestion never names the sender. */
export function boxMail(s: BoxRow, kind: BoxMailKind, link: string, comment?: { author: string; body: string; status: BoxStatus | null }) {
  const ref = reference(s.number);
  const first = s.employee_name.split(/\s+/)[0] || 'there';
  const head =
    kind === 'new'
      ? {
          subject: `Suggestion box ${ref}: ${s.title}`,
          title: 'Suggestion box',
          hi: 'Hi',
          intro: s.anonymous ? 'Someone has posted an anonymous suggestion. You can comment back in Tally Smart Portal; they will see it in their Employee portal.' : `${s.employee_name} has posted a suggestion. You can comment back in Tally Smart Portal.`,
        }
      : {
          subject: `Reply to your suggestion ${ref}: ${s.title}`,
          title: 'Suggestion reply',
          hi: `Hi ${first}`,
          intro: `${comment?.author || 'The manager'} has replied to your suggestion${s.anonymous ? ' (sent anonymously: your name is still hidden from them)' : ''}.`,
        };
  const lines: [string, string][] = [['Reference', ref]];
  if (kind === 'new') lines.push(['From', senderName(s)]);
  lines.push(['About', CATEGORIES[s.category]], ['Title', s.title]);
  if (kind === 'new') lines.push(['Suggestion', s.body]);
  if (kind === 'comment' && comment) {
    if (comment.status) lines.push(['Status', STATUSES[comment.status]]);
    if (comment.body) lines.push(['Comment', comment.body]);
  }
  const textBody = `${head.hi},\n\n${head.intro}\n\n${lines.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nOpen it: ${link}\n\nTally Smart Portal\n`;
  const htmlBody = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#18181B;max-width:600px">
    <div style="background:#1E1E21;color:#fff;padding:14px 18px;border-bottom:5px solid #D60000">
      <div style="color:#FF1A1A;font-size:11px;letter-spacing:4px;font-weight:bold">TALLY SOLUTIONS</div>
      <div style="font-size:20px;font-weight:bold;text-transform:uppercase">${esc(head.title)}</div>
      <div style="color:#A1A1AA;font-size:12px">NO. ${esc(ref)}</div></div>
    <p>${esc(head.hi)},</p>
    <p>${esc(head.intro)}</p>
    <table style="border-collapse:collapse">${lines
      .map(([k, v]) => `<tr><td style="padding:3px 14px 3px 0;color:#6B6B74;font-size:12px;text-transform:uppercase;vertical-align:top">${esc(k)}</td><td style="padding:3px 0;font-weight:bold;white-space:pre-wrap">${esc(v)}</td></tr>`)
      .join('')}</table>
    <p><a href="${esc(link)}" style="display:inline-block;background:#D60000;color:#fff;text-decoration:none;font-weight:bold;padding:10px 16px;border-radius:6px">Open ${esc(ref)}</a></p>
    <p style="color:#6B6B74;font-size:12px">Tally Smart Portal</p></div>`;
  return { subject: head.subject, text: textBody, html: htmlBody };
}

/** Send a suggestion box email. Returns sent / failed / not_configured / no_address. Never throws. */
export async function emailBox(s: BoxRow, kind: BoxMailKind, log: (e: unknown, m: string) => void, comment?: { author: string; body: string; status: BoxStatus | null }): Promise<string> {
  const to = kind === 'comment' ? [s.employee_email].filter(Boolean) : await managerEmails('suggestion_box');
  if (!to.length) return 'no_address';
  if (!mailConfigured()) return 'not_configured';
  try {
    await sendMail({ to, ...boxMail(s, kind, `${config.publicUrl}/admin/suggestion-box/${s.id}`, comment) });
    return 'sent';
  } catch (e) {
    log(e, `Suggestion box email (${kind}) for ${reference(s.number)} failed`);
    return 'failed';
  }
}
