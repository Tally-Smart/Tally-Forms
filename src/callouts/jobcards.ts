import { one, query, tx } from '../db.js';
import { HttpError } from '../lib/errors.js';
import type { Me } from './model.js';

// Job cards on a callout: link one or more submitted Sign-off & Handover forms (job cards) to a callout.
// The callout shows each one with a link to the submission and its PDF (Jandre, 2026-12-14).

export const JOBCARD_FORM = 'signoff-handover';

export interface JobCard {
  id: string;
  reference: string;
  client: string;
  site: string;
  handover_date: string;
  technician: string;
  linked_by?: string;
  linked_at?: Date;
}

const COLS = `s.id, s.reference, coalesce(s.data->>'client', '') AS client, coalesce(s.data->>'site_address_1', '') AS site,
  coalesce(s.data->>'handover_date', '') AS handover_date, coalesce(s.data->>'technician_name', '') AS technician`;

/** Words of a search, for ILIKE ALL. "TALQ8250" and "8250" both find SO-TALQ8250-01. */
export function searchWords(q: string): string[] {
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .map((w) => `%${w.replace(/[\\%_]/g, (ch) => '\\' + ch)}%`);
}

/** Final job cards whose reference (or client, site, technician) matches, newest first, without the ones already linked. */
export async function searchJobCards(calloutId: string, q: string): Promise<JobCard[]> {
  const words = searchWords(q.trim().slice(0, 100));
  if (!words.length) return [];
  return (
    await query<JobCard>(
      `SELECT ${COLS} FROM submissions s
        WHERE s.form_slug = $1 AND s.status = 'final'
          AND (lower(s.reference) || ' ' || s.search_text) ILIKE ALL ($2::text[])
          AND NOT EXISTS (SELECT 1 FROM callout_jobcards l WHERE l.callout_id = $3 AND l.jobcard_id = s.id)
        ORDER BY s.created_at DESC LIMIT 10`,
      [JOBCARD_FORM, words, calloutId],
    )
  ).rows;
}

export async function linkedJobCards(calloutId: string): Promise<JobCard[]> {
  return (
    await query<JobCard>(
      `SELECT ${COLS}, l.linked_by, l.linked_at FROM callout_jobcards l JOIN submissions s ON s.id = l.jobcard_id
        WHERE l.callout_id = $1 ORDER BY l.linked_at`,
      [calloutId],
    )
  ).rows;
}

/** The callouts a job card is linked to (shown on the job card's submission page). */
export async function calloutsFor(jobcardId: string): Promise<{ id: string; reference: string }[]> {
  return (
    await query<{ id: string; reference: string }>(
      `SELECT s.id, s.reference FROM callout_jobcards l JOIN submissions s ON s.id = l.callout_id WHERE l.jobcard_id = $1 ORDER BY s.created_at`,
      [jobcardId],
    )
  ).rows;
}

export async function isLinked(calloutId: string, jobcardId: string): Promise<boolean> {
  return !!(await one('SELECT 1 FROM callout_jobcards WHERE callout_id = $1 AND jobcard_id = $2', [calloutId, jobcardId]));
}

/** Link a job card and say so in the callout's discussion. Returns its reference. */
export async function linkJobCard(calloutId: string, status: string, jobcardId: string, me: Me): Promise<string> {
  return tx(async (c) => {
    const j = await one<{ reference: string }>(`SELECT reference FROM submissions WHERE id = $1 AND form_slug = $2 AND status = 'final'`, [jobcardId, JOBCARD_FORM], c);
    if (!j) throw new HttpError(400, 'That job card was not found (only submitted Sign-off & Handover forms can be linked)');
    const r = await c.query('INSERT INTO callout_jobcards (callout_id, jobcard_id, linked_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [calloutId, jobcardId, me.name]);
    if (!r.rowCount) throw new HttpError(400, `${j.reference} is already linked`);
    await c.query(`INSERT INTO callout_events (submission_id, author_id, user_name, kind, status, note) VALUES ($1, $2, $3, 'event', $4, $5)`, [
      calloutId, me.id, me.name, status, `${me.name} linked job card ${j.reference}`,
    ]);
    return j.reference;
  });
}

export async function unlinkJobCard(calloutId: string, status: string, jobcardId: string, me: Me): Promise<string | null> {
  return tx(async (c) => {
    const j = await one<{ reference: string }>(
      `DELETE FROM callout_jobcards l USING submissions s WHERE l.callout_id = $1 AND l.jobcard_id = $2 AND s.id = l.jobcard_id RETURNING s.reference`,
      [calloutId, jobcardId], c,
    );
    if (j) {
      await c.query(`INSERT INTO callout_events (submission_id, author_id, user_name, kind, status, note) VALUES ($1, $2, $3, 'event', $4, $5)`, [
        calloutId, me.id, me.name, status, `${me.name} unlinked job card ${j.reference}`,
      ]);
    }
    return j?.reference ?? null;
  });
}
