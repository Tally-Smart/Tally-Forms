import { one, query } from '../db.js';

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
