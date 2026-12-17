import { z } from 'zod';
import { one, query } from '../../db.js';
import { clip, deliver, type Device, type Payload } from '../../lib/push.js';
import { isAddonEnabled } from '../state.js';
import { ALL_STATUSES, CLOSED, fireDueReminders, reference, todaySA, type Status } from './model.js';

// Push notifications for the Tasks add-on (phones and computers). Devices, keys and sending are in the core
// (src/lib/push.ts, since v0.1.115, shared with Callouts); this file keeps the task events, wording and choices.
//
// Jandre's rules (2026-12-10):
// - Lock screen shows who did it, the task ref + title, and the start of a message, for everyone (Jandre, v0.1.36).
// - Five events, all on by default, each can be switched off per person, plus "mute all".
// - Private to-dos never notify. Nobody is notified about their own action.
// - Deadline check once a day at 06:00 (South African time).
// - Signing out keeps notifications on for that device, by the button or after idle minutes (Jandre, v0.1.113).
//   Only "Turn off on this device" or Remove in Your devices stops them.
// - Tasks switched off = nothing is sent (checked on every send).

export const EVENTS = {
  assigned: { label: 'A task is assigned to me', hint: 'Also when one is reassigned to you.' },
  invited: { label: 'I’m invited to a task', hint: '' },
  comment: { label: 'Someone writes in the discussion of a task I’m on', hint: '' },
  status: { label: 'The status changes on a task I created', hint: 'For example Completed or Feedback required.' },
  deadline: { label: 'Deadlines', hint: 'The day before a task is due, and the morning after it becomes overdue (06:00).' },
  reminder: { label: 'A reminder goes off on a task I’m on', hint: 'Set with “Remind me” on a task, by you or anyone else on it.' },
} as const;
export type PushEvent = keyof typeof EVENTS;
type Kind = PushEvent | 'overdue' | 'test';

/** Fallback wording, used only when the task can't be looked up. */
export const WORDING: Record<Kind, string> = {
  assigned: 'You have a new task',
  invited: 'You were invited to a task',
  comment: 'New message on a task',
  status: 'A task’s status changed',
  deadline: 'A task is due tomorrow',
  overdue: 'A task is overdue',
  reminder: 'Reminder about a task',
  test: 'Test notification: notifications work on this device',
};

export type { Payload };

/** What the detailed wording can mention. Everything is optional; missing bits are left out. */
export interface Context {
  number?: number;
  title?: string;
  actor?: string;
  preview?: string;
  status?: Status;
  deadline?: string | null;
  priority?: string;
  reassigned?: boolean;
  firstName?: string;
}

const shortDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '');

/** Detailed wording: who did what, on which task. */
export function detailed(kind: Kind, c: Context): { title: string; body: string } {
  const who = c.actor ? clip(c.actor, 40) : 'Someone';
  const task = [c.number ? reference(c.number) : '', c.title ? clip(c.title, 90) : ''].filter(Boolean).join(' · ') || 'a task';
  const extras = [c.priority === 'high' ? 'High priority' : '', c.deadline ? `Due ${shortDay(c.deadline)}` : ''].filter(Boolean).join(' · ');
  switch (kind) {
    case 'assigned':
      return { title: c.reassigned ? `${who} reassigned a task to you` : `New task from ${who}`, body: extras ? `${task}\n${extras}` : task };
    case 'invited':
      return { title: `${who} invited you to a task`, body: task };
    case 'comment':
      return { title: `${who} · ${c.number ? reference(c.number) : 'task'}${c.title ? ` ${clip(c.title, 50)}` : ''}`, body: c.preview ? clip(c.preview, 160) : 'New message' };
    case 'status':
      return { title: `${who} set ${c.number ? reference(c.number) : 'your task'} to ${c.status ? ALL_STATUSES[c.status] : 'a new status'}`, body: c.title ? clip(c.title, 120) : task };
    case 'deadline':
      return { title: `Due tomorrow: ${c.number ? reference(c.number) : 'a task'}`, body: c.title ? clip(c.title, 120) : 'A task is due tomorrow' };
    case 'overdue':
      return { title: `Overdue: ${c.number ? reference(c.number) : 'a task'}`, body: `${c.title ? clip(c.title, 100) : 'A task'}${c.deadline ? `\nWas due ${shortDay(c.deadline)}` : ''}` };
    case 'reminder':
      return { title: `Reminder: ${c.number ? reference(c.number) : 'a task'}`, body: `${c.title ? clip(c.title, 110) : 'A task'}${c.actor ? `\nSet by ${clip(c.actor, 40)}` : ''}` };
    case 'test':
      return { title: c.firstName ? `Hi ${c.firstName}` : 'Tally Smart Portal', body: 'Notifications work on this device.' };
  }
}

/** The detailed wording, with the generic one kept as a fallback when there is no task context. */
export function payloadFor(kind: Kind, taskId?: string, c?: Context): { generic: Payload; detailed: Payload } {
  const base = {
    url: taskId ? `/admin/tasks/${taskId}` : '/admin/tasks/notifications',
    // One notification per task on the device: a newer one replaces the older one instead of stacking up.
    tag: taskId ? `task-${taskId}` : `tasks-${kind}`,
  };
  const generic = { title: 'Tally Smart Portal', body: WORDING[kind], ...base };
  return { generic, detailed: c ? { ...detailed(kind, c), ...base } : generic };
}

// ------------------------------------------------------------------ choices (devices are in the core: src/lib/push.ts)

export type Prefs = { muted: boolean } & Record<PushEvent, boolean>;
export const DEFAULT_PREFS: Prefs = { muted: false, assigned: true, invited: true, comment: true, status: true, deadline: true, reminder: true };

const bool = z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true' || v === 'on');
export const prefsSchema = z.object({
  muted: bool.optional().default(false),
  assigned: bool.optional().default(false),
  invited: bool.optional().default(false),
  comment: bool.optional().default(false),
  status: bool.optional().default(false),
  deadline: bool.optional().default(false),
  reminder: bool.optional().default(false),
});

export async function getPrefs(userId: string): Promise<Prefs> {
  const r = await one<Prefs>('SELECT muted, assigned, invited, comment, status, deadline, reminder FROM tasks_push_prefs WHERE user_id = $1', [userId]);
  return r ?? { ...DEFAULT_PREFS };
}

export async function savePrefs(userId: string, p: Prefs): Promise<void> {
  await query(
    `INSERT INTO tasks_push_prefs (user_id, muted, assigned, invited, comment, status, deadline, reminder) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (user_id) DO UPDATE SET muted = $2, assigned = $3, invited = $4, comment = $5, status = $6, deadline = $7, reminder = $8, updated_at = now()`,
    [userId, p.muted, p.assigned, p.invited, p.comment, p.status, p.deadline, p.reminder],
  );
}

// ------------------------------------------------------------------ sending

/** Who should get it: never the person who did it, never muted, never someone who switched that event off. */
export function wanted(recipients: { id: string; prefs: Prefs }[], event: PushEvent, actorId: string | null): string[] {
  return recipients.filter((r) => r.id !== actorId && !r.prefs.muted && r.prefs[event]).map((r) => r.id);
}

/** Send to every device of these people. Never throws: a notification failing must not break saving a task. */
export async function sendTo(userIds: string[], event: PushEvent | 'overdue' | 'test', p: { generic: Payload; detailed: Payload }, opts: { force?: boolean } = {}): Promise<number> {
  if (!userIds.length) return 0;
  if (!opts.force && !isAddonEnabled('tasks')) return 0;
  const prefEvent: PushEvent | null = event === 'overdue' ? 'deadline' : event === 'test' ? null : event;
  try {
    const rows = (await query<Device & Prefs>(
      `SELECT s.endpoint, s.p256dh, s.auth, s.user_id,
              coalesce(p.muted, false) AS muted, coalesce(p.assigned, true) AS assigned, coalesce(p.invited, true) AS invited,
              coalesce(p.comment, true) AS comment, coalesce(p.status, true) AS status, coalesce(p.deadline, true) AS deadline,
              coalesce(p.reminder, true) AS reminder
         FROM push_subscriptions s JOIN users u ON u.id = s.user_id AND u.active AND u.role = 'user'
         LEFT JOIN tasks_push_prefs p ON p.user_id = s.user_id
        WHERE s.user_id = ANY($1::uuid[])`,
      [userIds],
    )).rows;
    return await deliver(rows.filter((r) => !prefEvent || (!r.muted && r[prefEvent])), p.detailed);
  } catch {
    return 0;
  }
}

/** Fire-and-forget from a route: the response never waits for phones. Looks the task up for the wording. */
export function notify(event: PushEvent, taskId: string, userIds: (string | null | undefined)[], actor: { id: string; name: string }, extra: Context = {}): void {
  const ids = [...new Set(userIds.filter((x): x is string => !!x && x !== actor.id))];
  if (!ids.length) return;
  void (async () => {
    const t = await one<{ number: number; title: string; deadline: string | null; priority: string }>(
      `SELECT number, title, to_char(deadline, 'YYYY-MM-DD') AS deadline, priority FROM tasks_tasks WHERE id = $1`,
      [taskId],
    ).catch(() => null);
    await sendTo(ids, event, payloadFor(event, taskId, { ...(t ?? {}), actor: actor.name, ...extra }));
  })();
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
  const rows = (await query<{ id: string; owner_id: string | null; assignee_id: string; deadline: string; number: number; title: string }>(
    `SELECT id, owner_id, assignee_id, to_char(deadline, 'YYYY-MM-DD') AS deadline, number, title FROM tasks_tasks
      WHERE assignee_id IS NOT NULL AND deadline IN ($1::date, $2::date) AND NOT (status = ANY($3::text[]))`,
    [addDays(today, 1), addDays(today, -1), closed],
  )).rows;
  let dueTomorrow = 0;
  let overdue = 0;
  for (const t of rows) {
    if (t.deadline === addDays(today, 1)) {
      dueTomorrow++;
      await sendTo([t.assignee_id], 'deadline', payloadFor('deadline', t.id, t));
    } else {
      overdue++;
      await sendTo([...new Set([t.assignee_id, t.owner_id].filter((x): x is string => !!x))], 'overdue', payloadFor('overdue', t.id, t));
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

// ------------------------------------------------------------------ reminders (checked every minute)

/**
 * Sends reminders whose time has come to everyone on the task. The person who set it gets one too (it's
 * their own reminder), so unlike other events the actor is not left out. Off while Tasks is switched off;
 * reminders then wait and go off once it is switched back on.
 */
export async function reminderTick(log: (m: string) => void, at = new Date()): Promise<number> {
  if (!isAddonEnabled('tasks')) return 0;
  const fired = await fireDueReminders(at);
  for (const r of fired) await sendTo(r.members, 'reminder', payloadFor('reminder', r.id, { number: r.number, title: r.title, actor: r.remind_by ?? undefined }));
  if (fired.length) log(`Tasks: ${fired.length} reminder${fired.length === 1 ? '' : 's'} went off`);
  return fired.length;
}

let timer: NodeJS.Timeout | null = null;
export function startDeadlineTimer(log: (m: string) => void): void {
  if (timer) return;
  const tick = () => {
    void deadlineTick(log).catch((e) => log(`Tasks: deadline check failed: ${(e as Error).message}`));
    void reminderTick(log).catch((e) => log(`Tasks: reminder check failed: ${(e as Error).message}`));
  };
  timer = setInterval(tick, 60_000);
  timer.unref();
  tick();
}
