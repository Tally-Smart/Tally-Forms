import { config } from '../config.js';
import { one, query } from '../db.js';

export const RETENTION_MIN = 30;
export const RETENTION_MAX = 3650;

export async function getRetentionDays(): Promise<number> {
  const r = await one<{ value: unknown }>(`SELECT value FROM settings WHERE key = 'retention_days'`);
  const n = Number(r?.value);
  return Number.isInteger(n) && n >= RETENTION_MIN ? n : config.defaultRetentionDays;
}

export async function setRetentionDays(days: number): Promise<void> {
  await query(
    `INSERT INTO settings (key, value) VALUES ('retention_days', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(days)],
  );
}

export async function getRecipients(slug: string): Promise<string[]> {
  const r = await one<{ emails: string[] }>('SELECT emails FROM form_recipients WHERE form_slug = $1', [slug]);
  return r?.emails ?? [];
}

export async function setRecipients(slug: string, emails: string[]): Promise<void> {
  await query(
    `INSERT INTO form_recipients (form_slug, emails) VALUES ($1, $2)
     ON CONFLICT (form_slug) DO UPDATE SET emails = EXCLUDED.emails, updated_at = now()`,
    [slug, emails],
  );
}
