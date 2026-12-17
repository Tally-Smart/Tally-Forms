import { z } from 'zod';
import { one, query } from '../db.js';
import { clip, deliver, type Device, type Payload } from '../lib/push.js';
import { STATUSES, fireDueReminders, type Status } from './model.js';

// Push notifications for callouts (Jandre, 2026-12-17): when a new callout comes in, and when anything changes
// on one (status, update, message, visit details, people, job cards).
// - New callout: every office user.
// - A change: every office user (or, if they ticked "only callouts I'm on", only when they are on it), and the
//   service providers on that callout.
// - Never the person who did it. Each person can switch either kind off, or mute callouts, on all their devices.
// Same devices as Tasks notifications (src/lib/push.ts). Still no emails for callouts.

export const CALLOUT_EVENTS = {
  new_callout: { label: 'A new callout comes in', hint: 'Office users only.' },
  changes: { label: 'Something changes on a callout', hint: 'Status, a progress update, a message, the visit details, people added or removed, a job card linked.' },
} as const;

export type Change = 'new' | 'status' | 'update' | 'message' | 'details' | 'people' | 'jobcard' | 'reminder';

export interface Prefs {
  muted: boolean;
  new_callout: boolean;
  changes: boolean;
  only_mine: boolean;
}
export const DEFAULT_PREFS: Prefs = { muted: false, new_callout: true, changes: true, only_mine: false };

const bool = z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true' || v === 'on');
/** The settings form: unticked boxes arrive missing and mean off. */
export const prefsSchema = z.object({
  muted: bool.optional().default(false),
  new_callout: bool.optional().default(false),
  changes: bool.optional().default(false),
  only_mine: bool.optional().default(false),
});

export async function getPrefs(userId: string): Promise<Prefs> {
  return (await one<Prefs>('SELECT muted, new_callout, changes, only_mine FROM callout_push_prefs WHERE user_id = $1', [userId])) ?? { ...DEFAULT_PREFS };
}

export async function savePrefs(userId: string, p: Prefs): Promise<void> {
  await query(
    `INSERT INTO callout_push_prefs (user_id, muted, new_callout, changes, only_mine) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id) DO UPDATE SET muted = $2, new_callout = $3, changes = $4, only_mine = $5, updated_at = now()`,
    [userId, p.muted, p.new_callout, p.changes, p.only_mine],
  );
}

/** What the wording can mention. */
export interface Context {
  reference: string;
  company?: string;
  site?: string;
  urgency?: string;
  system?: string;
  problem?: string;
  actor?: string;
  status?: Status;
  /** Message or update text, the visit changes, the person added or removed, or the job card. */
  text?: string;
  /** People: "added" or "removed"; true when it's the person being told. */
  removed?: boolean;
  you?: boolean;
}

/** Lock-screen wording: who did what, on which callout. */
export function calloutPayload(kind: Change, id: string, c: Context): Payload {
  const who = c.actor ? clip(c.actor, 40) : 'Someone';
  const where = [c.company, c.site].map((x) => clip(String(x ?? ''), 60)).filter(Boolean).join(' · ') || 'Callout';
  const ref = c.reference;
  let title: string;
  let body = where;
  switch (kind) {
    case 'new':
      title = `New callout${c.urgency === 'Urgent' ? ' (Urgent)' : ''} · ${ref}`;
      body = `${where}${c.system || c.problem ? `\n${[c.system, c.problem ? clip(c.problem, 110) : ''].filter(Boolean).join(': ')}` : ''}`;
      break;
    case 'status':
      title = `${who} set ${ref} to ${c.status ? STATUSES[c.status] : 'a new status'}`;
      break;
    case 'update':
      title = `${who} · update on ${ref}`;
      body = c.text ? clip(c.text, 160) : where;
      break;
    case 'message':
      title = `${who} · ${ref}`;
      body = c.text ? clip(c.text, 160) : 'New message';
      break;
    case 'details':
      title = `${who} changed the visit on ${ref}`;
      body = c.text ? `${clip(c.text, 120)}\n${where}` : where;
      break;
    case 'people':
      title = c.you ? `${who} ${c.removed ? 'removed you from' : 'added you to'} ${ref}` : `${who} ${c.removed ? 'removed' : 'added'} ${clip(c.text ?? 'someone', 40)} ${c.removed ? 'from' : 'to'} ${ref}`;
      break;
    case 'reminder':
      title = `Reminder: ${ref}`;
      body = `${where}${c.text ? `\nSet by ${clip(c.text, 40)}` : ''}`;
      break;
    case 'jobcard':
      title = `${who} ${c.removed ? 'unlinked' : 'linked'} job card ${c.text ?? ''} ${c.removed ? 'from' : 'to'} ${ref}`.replace(/\s+/g, ' ');
      break;
  }
  // One notification per callout on the device: a newer one replaces the older one instead of stacking up.
  return { title, body, url: `/admin/callouts/${id}`, tag: `callout-${id}` };
}

/** Devices that should get it: see the rules at the top of this file. */
export async function devicesFor(subId: string, kind: Change, actorId: string | null, only?: string[], setterId: string | null = null): Promise<Device[]> {
  return (
    await query<Device>(
      `SELECT s.endpoint, s.p256dh, s.auth, s.user_id
         FROM push_subscriptions s
         JOIN users u ON u.id = s.user_id AND u.active
         LEFT JOIN callout_push_prefs p ON p.user_id = u.id
         LEFT JOIN callout_members m ON m.submission_id = $1 AND m.user_id = u.id
        WHERE u.id IS DISTINCT FROM $2::uuid
          AND NOT coalesce(p.muted, false)
          AND ($4::uuid[] IS NULL OR u.id = ANY($4::uuid[]))
          AND CASE WHEN $3 = 'new' THEN u.role = 'user' AND coalesce(p.new_callout, true)
                   -- "Remind me": the person who set it and everyone on the callout.
                   WHEN $3 = 'reminder' THEN m.user_id IS NOT NULL OR u.id = $5::uuid
                   ELSE coalesce(p.changes, true) AND (
                     (u.role = 'user' AND (NOT coalesce(p.only_mine, false) OR m.user_id IS NOT NULL))
                     OR (u.role = 'technician' AND m.user_id IS NOT NULL))
              END`,
      [subId, actorId, kind, only ?? null, setterId],
    )
  ).rows;
}

/**
 * Fire-and-forget from a route: the response never waits for phones, and a failure never breaks saving.
 * personId (someone added): that person gets "added you to" wording.
 */
export function notifyCallout(kind: Change, subId: string, actor: { id: string; name: string } | null, extra: Omit<Context, 'reference'> & { personId?: string } = {}): void {
  void (async () => {
    const s = await one<{ reference: string; data: Record<string, unknown> }>('SELECT reference, data FROM submissions WHERE id = $1', [subId]);
    if (!s) return;
    const d = s.data;
    const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
    const c: Context = {
      reference: s.reference, company: str('company'), site: str('site_name'), urgency: str('urgency'), system: str('system_type'), problem: str('fault_description'),
      actor: actor?.name, ...extra,
    };
    const all = await devicesFor(subId, kind, actor?.id ?? null);
    const { personId } = extra;
    const others = personId ? all.filter((x) => x.user_id !== personId) : all;
    await deliver(others, calloutPayload(kind, subId, c));
    // The person just added gets "added you to" wording instead.
    if (personId) await deliver(all.filter((x) => x.user_id === personId), calloutPayload(kind, subId, { ...c, you: true }));
  })().catch((e) => console.error('Callout notification failed', e));
}

/** A "Remind me" went off: tell the person who set it and everyone on the callout. */
export async function notifyReminder(subId: string, setterId: string | null, setterName: string | null): Promise<void> {
  const s = await one<{ reference: string; data: Record<string, unknown> }>('SELECT reference, data FROM submissions WHERE id = $1', [subId]);
  if (!s) return;
  const str = (k: string) => (typeof s.data[k] === 'string' ? (s.data[k] as string) : '');
  await deliver(await devicesFor(subId, 'reminder', null, undefined, setterId), calloutPayload('reminder', subId, { reference: s.reference, company: str('company'), site: str('site_name'), text: setterName ?? undefined }));
}

/** Checks every minute for callout reminders that are due (like Tasks). Started once at server start. */
let timer: NodeJS.Timeout | null = null;
export function startCalloutReminders(log: (m: string) => void): void {
  if (timer) return;
  const tick = () =>
    void fireDueReminders()
      .then(async (fired) => {
        for (const r of fired) await notifyReminder(r.id, r.remind_by_id, r.remind_by).catch(() => {});
        if (fired.length) log(`Callouts: ${fired.length} reminder${fired.length === 1 ? '' : 's'} went off`);
      })
      .catch((e) => log(`Callouts: reminder check failed: ${(e as Error).message}`));
  timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
}
