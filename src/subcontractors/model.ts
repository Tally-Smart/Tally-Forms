import { one, query } from '../db.js';
import { addDays, isoOf, todaySA, validIsoDate } from '../leave/model.js';

// Service Provider portal: certificates (PDF) that technicians upload. Seen only by the technician and the manager.

export const MAX_CERT_BYTES = 10 * 1024 * 1024;
export const MAX_CERTS = 50;
/** A certificate is flagged this many days before it expires. */
export const EXPIRY_WARN_DAYS = 30;

export interface CertRow {
  id: string;
  user_id: string;
  title: string;
  expires_on: Date | null;
  file_name: string;
  size: number;
  created_at: Date;
}

export const isPdf = (b: Buffer) => b.length > 8 && b.subarray(0, 5).toString('latin1') === '%PDF-';

/** Title and expiry from the upload's query string. Returns an error message or clean values. */
export function cleanCertMeta(q: { title?: unknown; expires?: unknown; name?: unknown }): { error: string } | { title: string; expires: string | null; fileName: string } {
  const fileName = String(q.name ?? '').replace(/[\\/\r\n"]/g, '').trim().slice(0, 150) || 'certificate.pdf';
  const title = String(q.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 150) || fileName.replace(/\.pdf$/i, '');
  if (title.length < 2) return { error: 'Give the certificate a name' };
  const e = String(q.expires ?? '').trim();
  if (e && !validIsoDate(e)) return { error: 'The expiry date is not a valid date' };
  if (e && (e < '1990-01-01' || e > '2100-12-31')) return { error: 'The expiry date looks wrong' };
  return { title, expires: e || null, fileName: /\.pdf$/i.test(fileName) ? fileName : `${fileName}.pdf` };
}

export type ExpiryState = 'expired' | 'soon' | 'ok' | 'none';

export function expiryState(expires: Date | string | null, today = todaySA()): ExpiryState {
  if (!expires) return 'none';
  const e = isoOf(expires);
  if (e < today) return 'expired';
  if (e <= addDays(today, EXPIRY_WARN_DAYS)) return 'soon';
  return 'ok';
}

export const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export async function listCerts(userId: string): Promise<CertRow[]> {
  return (await query<CertRow>('SELECT id, user_id, title, expires_on, file_name, size, created_at FROM certificates WHERE user_id = $1 ORDER BY expires_on NULLS LAST, title', [userId])).rows;
}

export async function countCerts(userId: string): Promise<number> {
  return (await query<{ n: number }>('SELECT count(*)::int AS n FROM certificates WHERE user_id = $1', [userId])).rows[0].n;
}

export async function addCert(userId: string, meta: { title: string; expires: string | null; fileName: string }, bytes: Buffer): Promise<CertRow> {
  return (
    await query<CertRow>(
      `INSERT INTO certificates (user_id, title, expires_on, file_name, size, bytes) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, user_id, title, expires_on, file_name, size, created_at`,
      [userId, meta.title, meta.expires, meta.fileName, bytes.length, bytes],
    )
  ).rows[0];
}

export async function getCert(id: string): Promise<(CertRow & { bytes: Buffer }) | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one('SELECT * FROM certificates WHERE id = $1', [id]);
}

export async function deleteCert(id: string): Promise<void> {
  await query('DELETE FROM certificates WHERE id = $1', [id]);
}
