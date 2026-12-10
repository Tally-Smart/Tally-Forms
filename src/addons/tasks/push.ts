import webpush from 'web-push';
import { z } from 'zod';
import { config } from '../../config.js';
import { one, query } from '../../db.js';
import { isAddonEnabled } from '../state.js';
import { CLOSED, todaySA } from './model.js';

// Push notifications for the Tasks add-on (phones and computers), the free browser "Web Push" standard:
// no Firebase, no Apple account. The server signs each message with its own key pair (VAPID), made once
// at first start and kept in the settings table, so nothing has to be set up on the server.
//
// Jandre's rules (2026-12-10):
// - Wording on the lock screen is generic ("You have a new task"): no task title, no names. Might change later.
// - Five events, all on by default, each can be switched off per person, plus "mute all".
// - Private to-dos never notify. Nobody is notified about their own action.
// - Deadline check once a day at 06:00 (South African time).
// - Pressing Sign out stops notifications on that device. The 5-minute idle sign-out does not.
// - Tasks switched off = nothing is sent (checked on every send).

export const EVENTS = {
  assigned: { label: 'A task is assigned to me', hint: 'Also when one is reassigned to you.' },
  invited: { label: 'I’m invited to a task', hint: '' },
  comment: { label: 'Someone writes in the discussion of a task I’m on', hint: '' },
  status: { label: 'The status changes on a task I created', hint: 'For example Completed or Feedback required.' },
  deadline: { label: 'Deadlines', hint: 'The day before a task is due, and the morning after it becomes overdue (06:00).' },
} as const;
export type PushEvent = keyof typeof EVENTS;
type Kind = PushEvent | 'overdue' | 'test';

/** Lock-screen text. Generic on purpose (Jandre): nobody nearby learns what the task is or who sent it. */
export const WORDING: Record<Kind, string> = {
  assigned: 'You have a new task',
  invited: 'You were invited to a task',
  comment: 'New message on a task',
  status: 'A task’s status changed',
  deadline: 'A task is due tomorrow',
  overdue: 'A task is overdue',
  test: 'Test notification: notifications work on this device',
};

export interface Payload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export function payloadFor(kind: Kind, taskId?: string): Payload {
  return {
    title: 'Tally Forms',
    body: WORDING[kind],
    url: taskId ? `/admin/tasks/${taskId}` : '/admin/tasks/notifications',
    // One notification per task on the device: a newer one replaces the older one instead of stacking up.
    tag: taskId ? `task-${taskId}` : `tasks-${kind}`,
  };
}

// ------------------------------------------------------------------ keys

const KEY_SETTING = 'addon.tasks.vapid';
let keys: { publicKey: string; privateKey: string } | null = null;

export async function initPush(log: (m: string) => void): Promise<void> {
  const row = await one<{ value: { publicKey: string; privateKey: string } }>('SELECT value FROM settings WHERE key = $1', [KEY_SETTING]);
  if (row?.value?.publicKey && row.value.privateKey) keys = row.value;
  else {
    const made = webpush.generateVAPIDKeys();
    // ON CONFLICT DO NOTHING + read back: if two starts race, both end up with the same keys.
    await query(`INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING`, [KEY_SETTING, JSON.stringify(made)]);
    keys = (await one<{ value: typeof made }>('SELECT value FROM settings WHERE key = $1', [KEY_SETTING]))!.value;
    log('Tasks: made the push notification keys');
  }
  // Apple needs a mailto: or https: contact. PUBLIC_URL is https on the live site.
  const subject = /^https:\/\//.test(config.publicUrl) ? config.publicUrl : 'mailto:noreply@tallysmart.co.za';
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
}

export const publicKey = (): string | null => keys?.publicKey ?? null;

// ------------------------------------------------------------------ devices and choices

export const subscriptionSchema = z.object({
  endpoint: z.string().url().max(1000).refine((u) => u.startsWith('https://'), 'Not a push address'),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(4).max(100) }),
  device: z.string().max(120).optional().default(''),
});
export const endpointSchema = z.object({ endpoint: z.string().max(1000) });

export async function saveSubscription(userId: string, s: z.infer<typeof subscriptionSchema>): Promise<void> {
  await query(
    `INSERT INTO tasks_push_subscriptions (endpoint, user_id, p256dh, auth, device) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, device = EXCLUDED.device,
       created_at = CASE WHEN tasks_push_subscriptions.user_id = EXCLUDED.user_id THEN tasks_push_subscriptions.created_at ELSE now() END, last_error = NULL`,
    [s.endpoint, userId, s.keys.p256dh, s.keys.auth, s.device],
  );
}

export async function removeSubscription(endpoint: string): Promise<void> {
  await query('DELETE FROM tasks_push_subscriptions WHERE endpoint = $1', [endpoint]);
}

export async function devices(userId: string) {
  return (await query<{ endpoint: string; device: string; created_at: Date; last_ok_at: Date | null; last_error: string | null }>(
    'SELECT endpoint, device, created_at, last_ok_at, last_error FROM tasks_push_subscriptions WHERE user_id = $1 ORDER BY created_at',
    [userId],
  )).rows;
}

export type Prefs = { muted: boolean } & Record<PushEvent, boolean>;
export const DEFAULT_PREFS: Prefs = { muted: false, assigned: true, invited: true, comment: true, status: true, deadline: true };

const bool = z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true' || v === 'on');
export const prefsSchema = z.object({
  muted: bool.optional().default(false),
  assigned: bool.optional().default(false),
  invited: bool.optional().default(false),
  comment: bool.optional().default(false),
  status: bool.optional().default(false),
  deadline: bool.optional().default(false),
});

export async function getPrefs(userId: string): Promise<Prefs> {
  const r = await one<Prefs>('SELECT muted, assigned, invited, comment, status, deadline FROM tasks_push_prefs WHERE user_id = $1', [userId]);
  return r ?? { ...DEFAULT_PREFS };
}

export async function savePrefs(userId: string, p: Prefs): Promise<void> {
  await query(
    `INSERT INTO tasks_push_prefs (user_id, muted, assigned, invited, comment, status, deadline) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id) DO UPDATE SET muted = $2, assigned = $3, invited = $4, comment = $5, status = $6, deadline = $7, updated_at = now()`,
    [userId, p.muted, p.assigned, p.invited, p.comment, p.status, p.deadline],
  );
}

// ------------------------------------------------------------------ sending

/** Who should get it: never the person who did it, never muted, never someone who switched that event off. */
export function wanted(recipients: { id: string; prefs: Prefs }[], event: PushEvent, actorId: string | null): string[] {
  return recipients.filter((r) => r.id !== actorId && !r.prefs.muted && r.prefs[event]).map((r) => r.id);
}

type Sender = (sub: webpush.PushSubscription, body: string, opts: webpush.RequestOptions) => Promise<{ statusCode: number }>;
let sender: Sender = (sub, body, opts) => webpush.sendNotification(sub, body, opts);
/** Tests swap the network call out. */
export function setSender(fn: Sender): void {
  sender = fn;
}

/** Send to every device of these people. Never throws: a notification failing must not break saving a task. */
export async function sendTo(userIds: string[], event: PushEvent | 'overdue' | 'test', p: Payload, opts: { force?: boolean } = {}): Promise<number> {
  if (!keys || !userIds.length) return 0;
  if (!opts.force && !isAddonEnabled('tasks')) return 0;
  const prefEvent: PushEvent | null = event === 'overdue' ? 'deadline' : event === 'test' ? null : event;
  try {
    const rows = (await query<{ endpoint: string; p256dh: string; auth: string; user_id: string } & Prefs>(
      `SELECT s.endpoint, s.p256dh, s.auth, s.user_id,
              coalesce(p.muted, false) AS muted, coalesce(p.assigned, true) AS assigned, coalesce(p.invited, true) AS invited,
              coalesce(p.comment, true) AS comment, coalesce(p.status, true) AS status, coalesce(p.deadline, true) AS deadline
         FROM tasks_push_subscriptions s JOIN users u ON u.id = s.user_id AND u.active AND u.role = 'user'
         LEFT JOIN tasks_push_prefs p ON p.user_id = s.user_id
        WHERE s.user_id = ANY($1::uuid[])`,
      [userIds],
    )).rows;
    let sent = 0;
    const body = JSON.stringify(p);
    await Promise.all(
      rows
        .filter((r) => !prefEvent || (!r.muted && r[prefEvent]))
        .map(async (r) => {
          try {
            await sender({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, body, { TTL: 24 * 3600, urgency: 'high', topic: p.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32), timeout: 10_000 });
            sent++;
            await query('UPDATE tasks_push_subscriptions SET last_ok_at = now(), last_error = NULL WHERE endpoint = $1', [r.endpoint]);
          } catch (err) {
            const code = (err as { statusCode?: number }).statusCode;
            // 404/410: the browser dropped this device (app removed, permission taken away). Forget it.
            if (code === 404 || code === 410) await removeSubscription(r.endpoint);
            else await query('UPDATE tasks_push_subscriptions SET last_error = $2 WHERE endpoint = $1', [r.endpoint, String(code ?? (err as Error).message).slice(0, 200)]);
          }
        }),
    );
    return sent;
  } catch {
    return 0;
  }
}

/** Fire-and-forget from a route: the response never waits for phones. */
export function notify(event: PushEvent, taskId: string, userIds: (string | null | undefined)[], actorId: string | null): void {
  const ids = [...new Set(userIds.filter((x): x is string => !!x && x !== actorId))];
  if (!ids.length) return;
  void sendTo(ids, event, payloadFor(event, taskId));
}

// ------------------------------------------------------------------ deadline check (06:00 every day)

const RUN_SETTING = 'addon.tasks.deadline_run';
export const DEADLINE_HOUR = 6;

/** Hour and date in South Africa. */
function nowSA(d = new Date()): { day: string; hour: number } {
  const hour = Number(new Intl.DateTimeFormat('en-ZA', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Johannesburg' }).format(d));
  return { day: todaySA(), hour };
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Due tomorrow -> the assignee. First day overdue -> assignee and creator. Open, shared tasks only. */
export async function deadlineSweep(today: string): Promise<{ dueTomorrow: number; overdue: number }> {
  const closed = CLOSED as readonly string[];
  const rows = (await query<{ id: string; owner_id: string | null; assignee_id: string; deadline: string }>(
    `SELECT id, owner_id, assignee_id, to_char(deadline, 'YYYY-MM-DD') AS deadline FROM tasks_tasks
      WHERE assignee_id IS NOT NULL AND deadline IN ($1::date, $2::date) AND NOT (status = ANY($3::text[]))`,
    [addDays(today, 1), addDays(today, -1), closed],
  )).rows;
  let dueTomorrow = 0;
  let overdue = 0;
  for (const t of rows) {
    if (t.deadline === addDays(today, 1)) {
      dueTomorrow++;
      await sendTo([t.assignee_id], 'deadline', payloadFor('deadline', t.id));
    } else {
      overdue++;
      await sendTo([...new Set([t.assignee_id, t.owner_id].filter((x): x is string => !!x))], 'overdue', payloadFor('overdue', t.id));
    }
  }
  return { dueTomorrow, overdue };
}

/** Runs the check once per day at or after 06:00. Remembers the day in settings, so a restart doesn't send twice. */
export async function deadlineTick(log: (m: string) => void, at = new Date()): Promise<boolean> {
  if (!isAddonEnabled('tasks')) return false;
  const { day, hour } = nowSA(at);
  if (hour < DEADLINE_HOUR) return false;
  // Claim today's run: only one claim per day can succeed.
  const claimed = await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() WHERE settings.value <> EXCLUDED.value`,
    [RUN_SETTING, JSON.stringify(day)],
  );
  if (!claimed.rowCount) return false;
  const r = await deadlineSweep(day);
  if (r.dueTomorrow || r.overdue) log(`Tasks: deadline notifications for ${r.dueTomorrow} due tomorrow, ${r.overdue} overdue`);
  return true;
}

let timer: NodeJS.Timeout | null = null;
export function startDeadlineTimer(log: (m: string) => void): void {
  if (timer) return;
  const tick = () => void deadlineTick(log).catch((e) => log(`Tasks: deadline check failed: ${(e as Error).message}`));
  timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
}
