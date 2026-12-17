import { z } from 'zod';
import { one, query } from '../db.js';

// News: general announcements from management to every Tally employee. Only the manager (and the
// developer while they have manager rights) posts, edits and deletes them. Employees read them in the Employee
// portal: the "News" card shows what was posted in the last 7 days (or, when nothing was, the latest
// post), and "All news" lists every post. Service Providers don't see news. No emails.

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
  /** Picture (v0.1.56): the bytes are not loaded with the list, only whether there is one. */
  has_image: boolean;
  image_style: ImageStyle;
  image_updated_at: Date | null;
}

/** 'banner' = a wide strip across the top of the post (cropped to fit); 'picture' = shown whole under the text. */
export type ImageStyle = 'banner' | 'picture';
export const IMAGE_STYLES: Record<ImageStyle, string> = { banner: 'Banner across the top', picture: 'Picture under the text' };
/** Pictures are shrunk on the manager's device first; this is the most we accept after that. */
export const MAX_IMAGE_BYTES = 3_000_000;
const IMAGE_MIMES = ['image/jpeg', 'image/png'] as const;

const COLS = `id, title, body, posted_by, posted_by_name, created_at, updated_at, edited_by_name,
  image IS NOT NULL AS has_image, image_style, image_updated_at`;

/** What to do with the post's picture on a save. */
export type ImageChange = { kind: 'keep' } | { kind: 'remove' } | { kind: 'set'; mime: string; bytes: Buffer };

export const newsSchema = z.object({
  title: z.string().trim().min(1, 'Give the news a title').max(150, 'Keep the title under 150 characters'),
  body: z.string().trim().min(1, 'Write the news').max(5000, 'Keep it under 5000 characters'),
  image_style: z.enum(['banner', 'picture']).catch('picture'),
});
export type NewsInput = z.infer<typeof newsSchema>;

/** Reads the picture fields the form sends: image (a data: URL of a new JPG/PNG) and image_remove ('1'). */
export function imageChange(body: unknown): ImageChange | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const data = typeof b.image === 'string' ? b.image : '';
  if (data) {
    const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(data);
    if (!m || !(IMAGE_MIMES as readonly string[]).includes(m[1])) return { error: 'The picture must be a JPG or PNG' };
    const bytes = Buffer.from(m[2], 'base64');
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8, png = bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    if (!(m[1] === 'image/jpeg' ? jpeg : png)) return { error: 'The picture must be a JPG or PNG' };
    if (bytes.length > MAX_IMAGE_BYTES) return { error: 'The picture is too large (3 MB at most)' };
    return { kind: 'set', mime: m[1], bytes };
  }
  return b.image_remove === '1' || b.image_remove === true ? { kind: 'remove' } : { kind: 'keep' };
}

export const listNews = async (limit = 500) => (await query<NewsRow>(`SELECT ${COLS} FROM news_posts ORDER BY created_at DESC LIMIT $1`, [limit])).rows;
const isId = (id: string) => /^[0-9a-f-]{36}$/i.test(id);
export const getNews = (id: string) => (isId(id) ? one<NewsRow>(`SELECT ${COLS} FROM news_posts WHERE id = $1`, [id]) : Promise.resolve(null));
export const getNewsImage = (id: string) =>
  isId(id) ? one<{ image: Buffer; image_mime: string }>('SELECT image, image_mime FROM news_posts WHERE id = $1 AND image IS NOT NULL', [id]) : Promise.resolve(null);

/** SQL that applies an ImageChange, starting at parameter $n. */
function imageSql(img: ImageChange, n: number): { sql: string; params: unknown[] } {
  if (img.kind === 'set') return { sql: `, image = $${n}, image_mime = $${n + 1}, image_updated_at = now()`, params: [img.bytes, img.mime] };
  if (img.kind === 'remove') return { sql: ', image = NULL, image_mime = NULL, image_updated_at = NULL', params: [] };
  return { sql: '', params: [] };
}

export async function createNews(input: NewsInput, img: ImageChange, user: { id: string; name: string }): Promise<NewsRow> {
  const r = (await one<{ id: string }>(
    'INSERT INTO news_posts (title, body, image_style, posted_by, posted_by_name) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [input.title, input.body, input.image_style, user.id, user.name],
  ))!;
  if (img.kind === 'set') await query('UPDATE news_posts SET image = $2, image_mime = $3, image_updated_at = now() WHERE id = $1', [r.id, img.bytes, img.mime]);
  return (await getNews(r.id))!;
}

export async function updateNews(id: string, input: NewsInput, img: ImageChange, user: { name: string }): Promise<NewsRow | null> {
  if (!isId(id)) return null;
  const x = imageSql(img, 6);
  const r = await one<{ id: string }>(
    `UPDATE news_posts SET title = $2, body = $3, image_style = $4, edited_by_name = $5, updated_at = now()${x.sql} WHERE id = $1 RETURNING id`,
    [id, input.title, input.body, input.image_style, user.name, ...x.params],
  );
  return r ? getNews(r.id) : null;
}

export const deleteNews = async (id: string) => isId(id) && (await query('DELETE FROM news_posts WHERE id = $1', [id])).rowCount === 1;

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

/**
 * "New" for this person (v0.1.97): posted in the last 7 days and not seen by them yet. A post counts as seen once
 * they open the News dropdown while it is shown there, or open All news.
 */
export const isNewFor = (p: Pick<NewsRow, 'id' | 'created_at'>, read: ReadonlySet<string>, now = new Date()) => isThisWeek(p, now) && !read.has(p.id);

/** Which of these posts this person has already seen. */
export async function readIds(userId: string, ids: string[]): Promise<Set<string>> {
  const ok = ids.filter(isId);
  if (!ok.length) return new Set();
  const r = await query<{ news_id: string }>('SELECT news_id FROM news_reads WHERE user_id = $1 AND news_id = ANY($2::uuid[])', [userId, ok]);
  return new Set(r.rows.map((x) => x.news_id));
}

/** Marks posts as seen by this person (unknown ids are skipped). Returns how many were newly marked. */
export async function markRead(userId: string, ids: string[]): Promise<number> {
  const ok = [...new Set(ids.filter(isId))].slice(0, 500);
  if (!ok.length) return 0;
  const r = await query(
    'INSERT INTO news_reads (news_id, user_id) SELECT id, $1 FROM news_posts WHERE id = ANY($2::uuid[]) ON CONFLICT DO NOTHING',
    [userId, ok],
  );
  return r.rowCount ?? 0;
}

export async function newsCounts(): Promise<{ total: number; week: number; latest: Date | null }> {
  return (await one<{ total: number; week: number; latest: Date | null }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at > now() - interval '${WEEK_DAYS} days')::int AS week, max(created_at) AS latest FROM news_posts`,
  ))!;
}

/** "Thu 10 Dec 2026", in South African time. */
export const fmtPosted = (d: Date) => new Date(d).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' });
