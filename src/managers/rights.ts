import { query, tx } from '../db.js';

// Manager Portal Rights (Jandre, 11 Dec 2026): one Super Manager has every right; the (up to 3) managers below
// get only the Manager portal cards the Super Manager ticks for them. Each right covers the card, its pages,
// its accept/deny actions and its emails (e.g. new leave requests only email managers with Leave requests).

export const MANAGER_CARDS = [
  { id: 'projects', label: 'Projects & small jobs' },
  { id: 'employees', label: 'Employees' },
  { id: 'subcontractors', label: 'Subcontractors' },
  { id: 'leave', label: 'Leave requests' },
  { id: 'overtime', label: 'Overtime requests' },
  { id: 'credit_cards', label: 'Credit cards' },
  { id: 'claims', label: 'Personal claims' },
  { id: 'suggestion_box', label: 'Suggestion box' },
  { id: 'news', label: 'News of the week' },
  { id: 'form_settings', label: 'Form settings' },
  { id: 'users', label: 'Users' },
  { id: 'audit', label: 'Audit log' },
] as const;

export type CardId = (typeof MANAGER_CARDS)[number]['id'];
export const CARD_IDS: readonly CardId[] = MANAGER_CARDS.map((c) => c.id);
export const cardLabel = (id: CardId) => MANAGER_CARDS.find((c) => c.id === id)!.label;
export const isCardId = (s: string): s is CardId => (CARD_IDS as readonly string[]).includes(s);

/** The cards a manager may open, from the cards switched off for them. */
export function cardsFrom(off: readonly string[] | null | undefined): CardId[] {
  const o = new Set(off ?? []);
  return CARD_IDS.filter((c) => !o.has(c));
}

/** Cards switched off, per manager. */
export async function cardsOff(): Promise<Map<string, Set<CardId>>> {
  const rows = (await query<{ user_id: string; card: string }>('SELECT user_id, card FROM manager_card_off')).rows;
  const m = new Map<string, Set<CardId>>();
  for (const r of rows) if (isCardId(r.card)) (m.get(r.user_id) ?? m.set(r.user_id, new Set()).get(r.user_id)!).add(r.card);
  return m;
}

/** Save the ticks for one manager: the cards they may open (everything else is switched off). */
export async function setManagerCards(userId: string, allowed: readonly CardId[]): Promise<void> {
  const off = CARD_IDS.filter((c) => !allowed.includes(c));
  await tx(async (c) => {
    await c.query('DELETE FROM manager_card_off WHERE user_id = $1', [userId]);
    if (off.length) await c.query('INSERT INTO manager_card_off (user_id, card) SELECT $1, unnest($2::text[])', [userId, off]);
  });
}

/** A manager who steps down loses their ticks, so the next appointment starts with every card. */
export async function clearManagerCards(userId: string): Promise<void> {
  await query('DELETE FROM manager_card_off WHERE user_id = $1', [userId]);
}

export type SuperManager = { id: string; name: string; email: string };
export async function superManager(): Promise<SuperManager | null> {
  return (await query<SuperManager>('SELECT id, name, email FROM users WHERE is_super_manager AND active LIMIT 1')).rows[0] ?? null;
}

/** Hand the Super Manager role to someone (or take it away with null). A manager who becomes Super Manager leaves their Portal Admin slot. */
export async function setSuperManager(userId: string | null): Promise<void> {
  await tx(async (c) => {
    await c.query('UPDATE users SET is_super_manager = false, updated_at = now() WHERE is_super_manager');
    if (userId) {
      await c.query('UPDATE users SET is_super_manager = true, is_manager = false, updated_at = now() WHERE id = $1', [userId]);
      await c.query('DELETE FROM manager_card_off WHERE user_id = $1', [userId]);
    }
  });
}

// ------------------------------------------------------------------ who each card's emails go to

/** Cards that send emails to managers (new requests, edits, cancellations, new suggestions). */
export const EMAIL_CARDS: readonly CardId[] = ['leave', 'overtime', 'claims', 'suggestion_box'];
export const sendsEmail = (c: CardId) => EMAIL_CARDS.includes(c);

/** The Super Manager's own choice of addresses per card (cards not listed use the default). */
export async function customCardEmails(): Promise<Map<CardId, string[]>> {
  const rows = (await query<{ card: string; emails: string[] }>('SELECT card, emails FROM manager_card_email')).rows;
  return new Map(rows.filter((r) => isCardId(r.card)).map((r) => [r.card as CardId, r.emails]));
}

/** Set (or with null, go back to the default for) one card's email addresses. */
export async function setCardEmails(card: CardId, emails: string[] | null): Promise<void> {
  if (emails === null) await query('DELETE FROM manager_card_email WHERE card = $1', [card]);
  else
    await query(
      `INSERT INTO manager_card_email (card, emails) VALUES ($1, $2) ON CONFLICT (card) DO UPDATE SET emails = EXCLUDED.emails, updated_at = now()`,
      [card, emails],
    );
}
