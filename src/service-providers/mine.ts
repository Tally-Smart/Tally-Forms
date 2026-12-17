// Which submissions a service provider (technician login) sees under Submissions (Jandre, 2026-12-17):
// the ones they sent while signed in (owner_id: site reports they started, and other forms sent from
// a signed-in browser) and the ones that name them in a person field (Technician on Sign-off & Handover
// and Site Report, Trainer on the Training Register), matched on their name, case and spaces ignored.

/** Form fields that name the person who did the job. */
export const PERSON_FIELDS = ['technician_name', 'trainer_name'] as const;

const norm = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * SQL for "this submission is theirs", for a WHERE clause on the submissions table. Adds its two values
 * to params and uses their positions. Field names are fixed above, never from the request.
 */
export function mineSql(me: { id: string; name: string }, params: unknown[]): string {
  params.push(me.id);
  const id = params.length;
  params.push(norm(me.name));
  const name = params.length;
  const byName = PERSON_FIELDS.map((f) => `lower(regexp_replace(btrim(coalesce(data->>'${f}', '')), '\\s+', ' ', 'g')) = $${name}`);
  return `(owner_id = $${id} OR (length($${name}) > 0 AND (${byName.join(' OR ')})))`;
}

/** The same rule for one submission already loaded. */
export function isMine(me: { id: string; name: string }, sub: { owner_id: string | null; data: Record<string, unknown> }): boolean {
  if (sub.owner_id === me.id) return true;
  const n = norm(me.name);
  return !!n && PERSON_FIELDS.some((f) => norm(sub.data[f]) === n);
}
