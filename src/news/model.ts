import { z } from 'zod';
import { one, query } from '../db.js';

// News of the week: general announcements from management to every Tally employee. Only the manager (and the
// developer while they have manager rights) posts, edits and deletes them. Employees read them in the Employee
// portal: the "News of the week" card shows what was posted in the last 7 days (or, when nothing was, the latest
// post), and "All news" lists every post. Subcontractors don't see news. No emails.

export const WEEK_DAYS = 7;
/** At most this many posts on the Employee portal card; the rest are under All news. */
export const CARD_MAX = 3;

export interface NewsRow {
  id: string;
  title: string;
  body: string;
  posted_by: string | null;
  posted_by_name: string;
  created_at: Date;
  updated_at: Date;
  edited_by_name: string;
}

export const newsSchema = z.object({
  title: z.string().trim().min(1, 'Give the news a title').max(150, 'Keep the title under 150 characters'),
  body: z.string().trim().min(1, 'Write the news').max(5000, 'Keep it under 5000 characters'),
});
export type NewsInput = z.infer<typeof newsSchema>;

export const listNews = async (limit = 500) => (await query<NewsRow>('SELECT * FROM news_posts ORDER BY created_at DESC LIMIT $1', [limit])).rows;
export const getNews = (id: string) => (/^[0-9a-f-]{36}$/i.test(id) ? one<NewsRow>('SELECT * FROM news_posts WHERE id = $1', [id]) : Promise.resolve(null));

export async function createNews(input: NewsInput, user: { id: string; name: string }): Promise<NewsRow> {
  return (await one<NewsRow>('INSERT INTO news_posts (title, body, posted_by, posted_by_name) VALUES ($1, $2, $3, $4) RETURNING *', [input.title, input.body, user.id, user.name]))!;
}

export async function updateNews(id: string, input: NewsInput, user: { name: string }): Promise<NewsRow | null> {
  return one<NewsRow>('UPDATE news_posts SET title = $2, body = $3, edited_by_name = $4, updated_at = now() WHERE id = $1 RETURNING *', [id, input.title, input.body, user.name]);
}

export const deleteNews = async (id: string) => (await query('DELETE FROM news_posts WHERE id = $1', [id])).rowCount === 1;

/** Posted in the last 7 days (measured from now). */
export const isThisWeek = (p: Pick<NewsRow, 'created_at'>, now = new Date()) => now.getTime() - new Date(p.created_at).getTime() < WEEK_DAYS * 86_400_000;

/**
 * What the Employee portal card shows, from posts newest first: this week's posts (at most CARD_MAX) or, when
 * nothing was posted this week, the latest post so the card is never empty while there is news.
 */
export function cardNews(rows: NewsRow[], now = new Date()): { posts: NewsRow[]; thisWeek: boolean } {
  const week = rows.filter((p) => isThisWeek(p, now));
  if (week.length) return { posts: week.slice(0, CARD_MAX), thisWeek: true };
  return { posts: rows.slice(0, 1), thisWeek: false };
}

export async function newsCounts(): Promise<{ total: number; week: number; latest: Date | null }> {
  return (await one<{ total: number; week: number; latest: Date | null }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at > now() - interval '${WEEK_DAYS} days')::int AS week, max(created_at) AS latest FROM news_posts`,
  ))!;
}

/** "Thu 10 Dec 2026", in South African time. */
export const fmtPosted = (d: Date) => new Date(d).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' });
