import { z } from 'zod';
import { one, query, tx, type Queryable } from '../../db.js';
import { HttpError } from '../../lib/errors.js';

// Tasks add-on: rules and database work. Private to-dos are seen only by their owner. Once assigned, the owner,
// the assignee and anyone invited see the task and its discussion. Nobody else can, the manager and developer included.

export const PRIVATE_STATUSES = { open: 'Open', in_progress: 'In progress', done: 'Done' } as const;
export const SHARED_STATUSES = { new: 'New', acknowledged: 'Acknowledged', in_progress: 'In progress', feedback: 'Feedback required', completed: 'Completed' } as const;
/** Set by the system while a reminder is waiting (Jandre, 2026-12-17), never picked. Goes back to the status before it. */
export const REMINDER_STATUS = { reminder: 'Reminder set' } as const;
export type Status = keyof typeof PRIVATE_STATUSES | keyof typeof SHARED_STATUSES | keyof typeof REMINDER_STATUS;
export const ALL_STATUSES: Record<Status, string> = { ...PRIVATE_STATUSES, ...SHARED_STATUSES, ...REMINDER_STATUS };
/** Pill colour class per status. */
export const STATUS_TONE: Record<Status, string> = { open: '', new: 'new', acknowledged: 'wait', in_progress: 'warn', feedback: 'tk-fb', done: 'ok', completed: 'ok', reminder: 'tk-rem' };
export const CLOSED: Status[] = ['done', 'completed'];

export const PRIORITIES = { high: 'High', normal: 'Normal', low: 'Low' } as const;
export type Priority = keyof typeof PRIORITIES;

export type Role = 'owner' | 'assignee' | 'invited';

export interface TaskRow {
  id: string;
  number: number;
  owner_id: string | null;
  owner_name: string;
  assignee_id: string | null;
  assignee_name: string | null;
  title: string;
  instruction: string;
  deadline: string | null;
  priority: Priority;
  job_ref: string;
  status: Status;
  status_by: string | null;
  status_at: Date | null;
  resolution: string;
  resolved_on: string | null;
  assigned_at: Date | null;
  remind_at: Date | null;
  remind_by: string | null;
  status_before_reminder: Status | null;
  created_at: Date;
  updated_at: Date;
}

export interface Me {
  id: string;
  name: string;
}

export const reference = (n: number) => `TK-${String(n).padStart(4, '0')}`;
export const isShared = (t: Pick<TaskRow, 'assignee_id' | 'assignee_name'>) => t.assignee_id !== null || t.assignee_name !== null;

/** The owner. If the owner's account was deleted, the assignee takes over the owner's rights. */
export function isOwner(t: Pick<TaskRow, 'owner_id' | 'assignee_id'>, meId: string): boolean {
  return t.owner_id === meId || (t.owner_id === null && t.assignee_id === meId);
}

/** What one person may do on one task. */
export function permissions(t: Pick<TaskRow, 'owner_id' | 'assignee_id' | 'assignee_name'>, meId: string) {
  const owner = isOwner(t, meId);
  const assignee = t.assignee_id === meId;
  const shared = isShared(t);
  return {
    owner,
    assignee,
    editDetails: owner,
    changeStatus: owner || assignee,
    resolve: owner || assignee,
    addUpdate: owner || assignee,
    comment: shared, // anyone who can see a shared task (owner, assignee, invited)
    addFiles: true,
    assign: owner,
    invite: owner && shared,
    remove: owner,
  };
}

/** The statuses someone can pick on this task. "New" is set by assigning, never picked. */
export function statusChoices(t: Pick<TaskRow, 'assignee_id' | 'assignee_name'>): Status[] {
  return isShared(t) ? ['acknowledged', 'in_progress', 'feedback', 'completed'] : ['open', 'in_progress', 'done'];
}

// ------------------------------------------------------------------ input
const day = z
  .string()
  .trim()
  .refine((v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Use a date like 2026-12-31')
  .transform((v) => (v === '' ? null : v));
const optText = (max: number) => z.string().trim().max(max).optional().default('');

export const newTaskSchema = z.object({
  title: z.string().trim().min(1, 'Give the task a title').max(200, 'Keep the title under 200 characters'),
  instruction: optText(5000),
  deadline: day.optional().default(null),
  priority: z.enum(['low', 'normal', 'high']).optional().default('normal'),
  job_ref: optText(60),
  assign_to: z.string().trim().optional().default(''),
  message: optText(5000),
});

export const detailsSchema = z.object({
  title: z.string().trim().min(1, 'Give the task a title').max(200, 'Keep the title under 200 characters'),
  instruction: optText(5000),
  deadline: day.optional().default(null),
  priority: z.enum(['low', 'normal', 'high'], { message: 'Pick a priority' }),
  job_ref: optText(60),
});

export const resolutionSchema = z.object({ resolution: optText(5000), resolved_on: day.optional().default(null) });
export const statusSchema = z.object({ status: z.enum(Object.keys(ALL_STATUSES) as [Status, ...Status[]], { message: 'Pick a status' }) });
export const entrySchema = z.object({
  kind: z.enum(['update', 'message']),
  body: z.string().trim().min(1, 'Write something first').max(5000, 'Keep it under 5000 characters'),
});
export const reminderSchema = z.object({
  remind_at: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, 'Pick a date and a time'),
});
export const MAX_REMINDER_DAYS = 366;

/** A date and time picked in South Africa ("2026-12-18T08:00") as the real moment. SA has no daylight saving: always +02:00. */
export function saLocalToDate(local: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+02:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The reminder time, checked: in the future (a minute of slack for slow clicks) and within a year. */
export function reminderMoment(local: string, now = new Date()): Date {
  const d = saLocalToDate(local);
  if (!d) throw new HttpError(400, 'Pick a date and a time');
  if (d.getTime() < now.getTime() - 60_000) throw new HttpError(400, 'That time has already passed. Pick a time in the future.');
  if (d.getTime() > now.getTime() + MAX_REMINDER_DAYS * 86_400_000) throw new HttpError(400, 'Pick a time within the next year');
  return d;
}

/** "2026-12-18T08:00" in South African time, for the date-and-time box. */
export function toSaLocal(d: Date): string {
  return new Date(d.getTime() + 2 * 3600_000).toISOString().slice(0, 16);
}

export const userPick = z.object({ user_id: z.string().trim().regex(/^[0-9a-f-]{36}$/i, 'Pick a person'), message: optText(5000) });

export function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new HttpError(400, r.error.issues[0].message);
  return r.data;
}

// ------------------------------------------------------------------ files
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES_PER_TASK = 30;
const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv', txt: 'text/plain', zip: 'application/zip', dwg: 'application/acad', msg: 'application/vnd.ms-outlook', eml: 'message/rfc822',
};
export const FILE_EXTS = Object.keys(FILE_TYPES);
/** Shown in the browser (PDFs, pictures); everything else downloads. */
export const INLINE_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** A safe file name and its type, from the name the browser sent. Null when the type is not allowed. */
export function fileKind(name: string | undefined): { name: string; mime: string } | null {
  const raw = String(name ?? '').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f"<>|*?:]/g, '').trim().slice(-150);
  const ext = (raw.includes('.') ? raw.split('.').pop()! : '').toLowerCase();
  const mime = FILE_TYPES[ext];
  if (!mime) return null;
  return { name: raw || `file.${ext}`, mime };
}

// ------------------------------------------------------------------ dates
export const todaySA = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });

/** "Overdue" / "Today" / "Tomorrow" / "Fri 12 Dec", with a tone for colouring. */
export function deadlineLabel(deadline: string | null, status: Status, today = todaySA()): { text: string; tone: '' | 'late' | 'soon' } {
  if (!deadline) return { text: 'No deadline', tone: '' };
  const d = new Date(`${deadline}T12:00:00Z`);
  const t = new Date(`${today}T12:00:00Z`);
  const days = Math.round((d.getTime() - t.getTime()) / 86_400_000);
  const nice = d.toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC', ...(d.getUTCFullYear() !== t.getUTCFullYear() ? { year: 'numeric' } : {}) });
  if (CLOSED.includes(status)) return { text: nice, tone: '' };
  if (days < 0) return { text: days === -1 ? 'Yesterday' : `${nice} (late)`, tone: 'late' };
  if (days === 0) return { text: 'Today', tone: 'soon' };
  if (days === 1) return { text: 'Tomorrow', tone: 'soon' };
  return { text: nice, tone: days <= 3 ? 'soon' : '' };
}

// ------------------------------------------------------------------ database
export const VIEWS = {
  open: 'Everything open',
  todo: 'My to-dos',
  to_me: 'Assigned to me',
  by_me: 'I assigned',
  invited: 'Invited to',
  closed: 'Completed',
  acknowledged: 'Acknowledged',
  past_due: 'Past due',
  reminders: 'Reminders',
} as const;
export type View = keyof typeof VIEWS;

const VIEW_WHERE: Record<View, string> = {
  open: `t.status NOT IN ('done', 'completed')`,
  todo: `t.assignee_id IS NULL AND t.assignee_name IS NULL AND t.status NOT IN ('done', 'completed')`,
  to_me: `t.assignee_id = $1 AND t.status NOT IN ('done', 'completed')`,
  by_me: `m.role = 'owner' AND t.assignee_name IS NOT NULL AND t.status NOT IN ('done', 'completed')`,
  invited: `m.role = 'invited' AND t.status NOT IN ('done', 'completed')`,
  closed: `t.status IN ('done', 'completed')`,
  // Same tasks as "Everything open" (anything I can see), narrowed down. $2 is today's date in South Africa.
  acknowledged: `t.status = 'acknowledged'`,
  past_due: `t.deadline < $2::date AND t.status NOT IN ('done', 'completed')`,
  // Every task I can see with a reminder still to go off, whatever its status (Jandre, 2026-12-17).
  reminders: `t.remind_at IS NOT NULL`,
};

/** First option = the default on every tab except Reminders (Jandre: latest activity on top). */
export const SORTS = {
  updated: 'Latest activity first',
  deadline: 'Deadline, soonest first',
  reminder: 'Reminder, soonest first',
  priority: 'Priority',
  created: 'Newest created first',
} as const;
export type Sort = keyof typeof SORTS;
const PRIO = `CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END`;
const SORT_SQL: Record<Sort, string> = {
  reminder: `t.remind_at ASC NULLS LAST, t.deadline ASC NULLS LAST, t.updated_at DESC`,
  deadline: `t.deadline ASC NULLS LAST, ${PRIO}, t.updated_at DESC`,
  updated: 't.updated_at DESC',
  priority: `${PRIO}, t.deadline ASC NULLS LAST, t.updated_at DESC`,
  created: 't.created_at DESC',
};

export interface ListRow extends TaskRow {
  my_role: Role;
  messages: number;
  unread: number;
  people: number;
}

/** Unread = messages and events by someone else since I last opened the task. */
const UNREAD = `(SELECT count(*) FROM tasks_entries e WHERE e.task_id = t.id AND e.kind IN ('message', 'event')
   AND e.author_id IS DISTINCT FROM m.user_id AND e.created_at > COALESCE(m.last_read_at, '-infinity'::timestamptz))::int`;

export async function listTasks(meId: string, view: View, sort: Sort, q: string, today: string): Promise<ListRow[]> {
  const params: unknown[] = [meId];
  if (view === 'past_due') params.push(today); // $2: Postgres rejects a parameter the query never uses
  const where = [VIEW_WHERE[view]];
  const words = q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
  if (words.length) {
    params.push(words);
    where.push(`lower(concat_ws(' ', 'tk-' || lpad(t.number::text, 4, '0'), t.title, t.instruction, t.job_ref, t.owner_name, t.assignee_name)) ILIKE ALL ($${params.length}::text[])`);
  }
  return (
    await query<ListRow>(
      `SELECT t.*, m.role AS my_role,
              (SELECT count(*) FROM tasks_entries e WHERE e.task_id = t.id AND e.kind = 'message')::int AS messages,
              ${UNREAD} AS unread,
              (SELECT count(*) FROM tasks_members x WHERE x.task_id = t.id)::int AS people
         FROM tasks_tasks t JOIN tasks_members m ON m.task_id = t.id AND m.user_id = $1
        WHERE ${where.join(' AND ')}
        ORDER BY ${SORT_SQL[sort]}
        LIMIT 500`,
      params,
    )
  ).rows;
}

export async function viewCounts(meId: string, today: string): Promise<Record<View, number>> {
  const sel = (Object.keys(VIEW_WHERE) as View[]).map((v) => `count(*) FILTER (WHERE ${VIEW_WHERE[v]})::int AS ${v}`).join(', ');
  return (await one<Record<View, number>>(`SELECT ${sel} FROM tasks_tasks t JOIN tasks_members m ON m.task_id = t.id AND m.user_id = $1`, [meId, today]))!;
}

/** The count on the Tasks tab: tasks with something new for me (unread messages/events, or newly assigned to me). */
export async function badgeCount(meId: string): Promise<number> {
  const r = await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM tasks_tasks t JOIN tasks_members m ON m.task_id = t.id AND m.user_id = $1
      WHERE (t.assignee_id = $1 AND t.status = 'new') OR ${UNREAD} > 0`,
    [meId],
  );
  return r?.n ?? 0;
}

/** A task, only if I am on it. Anyone else gets "not found", so they can't even tell it exists. */
export async function getTask(id: string, meId: string, db?: Queryable): Promise<(TaskRow & { my_role: Role }) | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one<TaskRow & { my_role: Role }>(
    `SELECT t.*, m.role AS my_role FROM tasks_tasks t JOIN tasks_members m ON m.task_id = t.id AND m.user_id = $2 WHERE t.id = $1`,
    [id, meId],
    db,
  );
}

export async function mustGetTask(id: string, meId: string, db?: Queryable) {
  const t = await getTask(id, meId, db);
  if (!t) throw new HttpError(404, 'Task not found');
  return t;
}

export interface Member {
  user_id: string;
  name: string;
  role: Role;
  added_at: Date;
}
export async function members(taskId: string): Promise<Member[]> {
  return (
    await query<Member>(
      `SELECT m.user_id, u.name, m.role, m.added_at FROM tasks_members m JOIN users u ON u.id = m.user_id
        WHERE m.task_id = $1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'assignee' THEN 1 ELSE 2 END, m.added_at`,
      [taskId],
    )
  ).rows;
}

export interface Entry {
  id: string;
  kind: 'update' | 'message' | 'event';
  author_id: string | null;
  author_name: string;
  body: string;
  created_at: Date;
}
export async function entries(taskId: string): Promise<Entry[]> {
  return (await query<Entry>('SELECT id, kind, author_id, author_name, body, created_at FROM tasks_entries WHERE task_id = $1 ORDER BY created_at, id', [taskId])).rows;
}

export interface FileRow {
  id: string;
  file_name: string;
  mime: string;
  size: number;
  added_by_id: string | null;
  added_by: string;
  created_at: Date;
}
export async function files(taskId: string): Promise<FileRow[]> {
  return (await query<FileRow>('SELECT id, file_name, mime, size, added_by_id, added_by, created_at FROM tasks_files WHERE task_id = $1 ORDER BY created_at', [taskId])).rows;
}

/** Office users (not technicians) someone can assign or invite. */
export async function staff(): Promise<{ id: string; name: string }[]> {
  return (await query<{ id: string; name: string }>(`SELECT id, name FROM users WHERE active AND role = 'user' ORDER BY lower(name)`)).rows;
}

async function staffUser(id: string, db: Queryable): Promise<{ id: string; name: string }> {
  const u = await one<{ id: string; name: string }>(`SELECT id, name FROM users WHERE id = $1 AND active AND role = 'user'`, [id], db);
  if (!u) throw new HttpError(400, 'That person can’t get tasks (only active office users can)');
  return u;
}

export async function addEntry(taskId: string, me: Me, kind: Entry['kind'], body: string, db?: Queryable): Promise<void> {
  await query('INSERT INTO tasks_entries (task_id, kind, author_id, author_name, body) VALUES ($1, $2, $3, $4, $5)', [taskId, kind, me.id, me.name, body], db);
  await query('UPDATE tasks_tasks SET updated_at = now() WHERE id = $1', [taskId], db);
  // My own entry doesn't count as unread for me.
  await query('UPDATE tasks_members SET last_read_at = now() WHERE task_id = $1 AND user_id = $2', [taskId, me.id], db);
}

export async function markRead(taskId: string, meId: string): Promise<void> {
  await query('UPDATE tasks_members SET last_read_at = now() WHERE task_id = $1 AND user_id = $2', [taskId, meId]);
}

export async function createTask(me: Me, input: z.infer<typeof newTaskSchema>): Promise<string> {
  return tx(async (c) => {
    const t = (await c.query<{ id: string }>(
      `INSERT INTO tasks_tasks (owner_id, owner_name, title, instruction, deadline, priority, job_ref) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [me.id, me.name, input.title, input.instruction, input.deadline, input.priority, input.job_ref],
    )).rows[0];
    await c.query(`INSERT INTO tasks_members (task_id, user_id, role, last_read_at) VALUES ($1, $2, 'owner', now())`, [t.id, me.id]);
    if (input.assign_to) await assignTask(t.id, me, input.assign_to, input.message, c);
    return t.id;
  });
}

/** Assign (or reassign) a task. The task becomes shared and starts again at "New" for the new assignee. */
/** Returns true when it was reassigned from someone else. */
export async function assignTask(taskId: string, me: Me, userId: string, message: string, db?: Queryable): Promise<boolean> {
  const run = async (c: Queryable) => {
    const t = await mustGetTask(taskId, me.id, c);
    if (!isOwner(t, me.id)) throw new HttpError(403, 'Only the person who created the task can assign it');
    if (userId === me.id) throw new HttpError(400, 'That’s you. Pick someone else to assign it to.');
    if (userId === t.assignee_id) throw new HttpError(400, `It’s already assigned to ${t.assignee_name}`);
    const u = await staffUser(userId, c);
    // The previous assignee stays on the card as an invited person, so they keep the discussion.
    if (t.assignee_id) await c.query(`UPDATE tasks_members SET role = 'invited' WHERE task_id = $1 AND user_id = $2`, [taskId, t.assignee_id]);
    await c.query(
      `INSERT INTO tasks_members (task_id, user_id, role) VALUES ($1, $2, 'assignee') ON CONFLICT (task_id, user_id) DO UPDATE SET role = 'assignee'`,
      [taskId, u.id],
    );
    await c.query(
      `UPDATE tasks_tasks SET assignee_id = $2, assignee_name = $3, status = 'new', status_by = $4, status_at = now(), assigned_at = now(), updated_at = now() WHERE id = $1`,
      [taskId, u.id, u.name, me.name],
    );
    await addEntry(taskId, me, 'event', t.assignee_name ? `${me.name} reassigned this from ${t.assignee_name} to ${u.name}` : `${me.name} assigned this to ${u.name}`, c);
    if (message) await addEntry(taskId, me, 'message', message, c);
    return !!t.assignee_id;
  };
  if (db) return run(db);
  return tx(run);
}

/** Returns the task when the status really changed on a shared task (so the creator can be notified), else null. */
export async function setStatus(taskId: string, me: Me, status: Status): Promise<{ id: string; owner_id: string | null; status: Status } | null> {
  return tx(async (c) => {
    const t = await mustGetTask(taskId, me.id, c);
    if (!permissions(t, me.id).changeStatus) throw new HttpError(403, 'Only the creator and the person it is assigned to can change the status');
    if (!statusChoices(t).includes(status)) throw new HttpError(400, `“${ALL_STATUSES[status]}” isn’t a status for this task`);
    if (t.status === status) return null;
    const closing = CLOSED.includes(status);
    await c.query(
      `UPDATE tasks_tasks SET status = $2, status_by = $3, status_at = now(), updated_at = now(), status_before_reminder = NULL,
              resolved_on = CASE WHEN $4 AND resolved_on IS NULL THEN $5::date ELSE resolved_on END WHERE id = $1`,
      [taskId, status, me.name, closing, todaySA()],
    );
    if (isShared(t)) await addEntry(taskId, me, 'event', `${me.name} set the status to ${ALL_STATUSES[status]}`, c);
    // Completed / Done: everything on the task counts as read for everyone on it, so the red dot and the
    // Tasks tab count go (Jandre, 2026-12-17). Anything written after this shows as new again.
    if (closing) await c.query('UPDATE tasks_members SET last_read_at = now() WHERE task_id = $1', [taskId]);
    if (!isShared(t)) return null;
    return { id: t.id, owner_id: t.owner_id, status };
  });
}

export async function invite(taskId: string, me: Me, userId: string): Promise<string> {
  return tx(async (c) => {
    const t = await mustGetTask(taskId, me.id, c);
    if (!permissions(t, me.id).invite) throw new HttpError(403, isShared(t) ? 'Only the person who created the task can invite people' : 'Assign the task first, then you can invite others');
    const u = await staffUser(userId, c);
    const r = await c.query(`INSERT INTO tasks_members (task_id, user_id, role) VALUES ($1, $2, 'invited') ON CONFLICT DO NOTHING`, [taskId, u.id]);
    if (!r.rowCount) throw new HttpError(400, `${u.name} is already on this task`);
    await addEntry(taskId, me, 'event', `${me.name} invited ${u.name}`, c);
    return u.name;
  });
}

export async function uninvite(taskId: string, me: Me, userId: string): Promise<void> {
  await tx(async (c) => {
    const t = await mustGetTask(taskId, me.id, c);
    if (!isOwner(t, me.id)) throw new HttpError(403, 'Only the person who created the task can remove people');
    const m = await one<{ name: string; role: Role }>(`SELECT u.name, m.role FROM tasks_members m JOIN users u ON u.id = m.user_id WHERE m.task_id = $1 AND m.user_id = $2`, [taskId, userId], c);
    if (!m) throw new HttpError(404, 'That person is not on this task');
    if (m.role !== 'invited') throw new HttpError(400, 'Only invited people can be removed. To change who does it, reassign the task.');
    await c.query('DELETE FROM tasks_members WHERE task_id = $1 AND user_id = $2', [taskId, userId]);
    await addEntry(taskId, me, 'event', `${me.name} removed ${m.name}`, c);
  });
}

// ------------------------------------------------------------------ reminders

/** SET part: leave "Reminder set" for the status the task had before (if nobody changed it meanwhile). */
const RESTORE_STATUS = `status = CASE WHEN status <> 'reminder' THEN status
            ELSE COALESCE(status_before_reminder, CASE WHEN assignee_name IS NULL THEN 'open' ELSE 'acknowledged' END) END,
       status_by = CASE WHEN status = 'reminder' THEN NULL ELSE status_by END,
       status_at = CASE WHEN status = 'reminder' THEN now() ELSE status_at END,
       status_before_reminder = NULL`;

/** Anyone on the task (owner, assignee, invited) may set, change or cancel its reminder. One per task. */
export async function setReminder(taskId: string, me: Me, at: Date): Promise<void> {
  const t = await mustGetTask(taskId, me.id);
  // The task shows "Reminder set" until it goes off or is cancelled, then goes back to the status it had.
  await query(
    `UPDATE tasks_tasks SET remind_at = $2, remind_by_id = $3, remind_by = $4,
            status_before_reminder = CASE WHEN status = 'reminder' THEN status_before_reminder ELSE status END,
            status = 'reminder', status_by = $4, status_at = now(), updated_at = now()
      WHERE id = $1`,
    [t.id, at, me.id, me.name],
  );
}

export async function clearReminder(taskId: string, me: Me): Promise<void> {
  const t = await mustGetTask(taskId, me.id);
  if (!t.remind_at) throw new HttpError(400, 'There is no reminder on this task');
  await query(`UPDATE tasks_tasks SET remind_at = NULL, remind_by_id = NULL, remind_by = NULL, updated_at = now(), ${RESTORE_STATUS} WHERE id = $1`, [t.id]);
}

export interface FiredReminder {
  id: string;
  number: number;
  title: string;
  remind_by: string | null;
  was: Date;
  members: string[];
}

/**
 * Reminders whose time has come. Each is claimed once (the row is cleared in the same statement, so two runs
 * can't both send it), then a "Reminder" line goes on the task's timeline with no author. An entry with no
 * author counts as new for everyone on the task, so the task gets its red dot again for all of them.
 */
export async function fireDueReminders(now = new Date()): Promise<FiredReminder[]> {
  return tx(async (c) => {
    const due = (await c.query<FiredReminder>(
      `UPDATE tasks_tasks t SET remind_at = NULL, remind_by_id = NULL, remind_by = NULL, updated_at = now(), ${RESTORE_STATUS}
         FROM (SELECT id, remind_at, remind_by FROM tasks_tasks WHERE remind_at <= $1 FOR UPDATE SKIP LOCKED) d
        WHERE t.id = d.id
        RETURNING t.id, t.number, t.title, d.remind_by, d.remind_at AS was,
                  ARRAY(SELECT m.user_id::text FROM tasks_members m WHERE m.task_id = t.id) AS members`,
      [now],
    )).rows;
    for (const r of due) {
      await c.query(`INSERT INTO tasks_entries (task_id, kind, author_id, author_name, body) VALUES ($1, 'event', NULL, 'Reminder', $2)`, [
        r.id,
        `⏰ Reminder${r.remind_by ? ` set by ${r.remind_by}` : ''}`,
      ]);
    }
    return due;
  });
}

/** Private to-dos whose owner was deleted can never be seen again: clear them out. */
export async function sweepOrphans(): Promise<number> {
  const r = await query(`DELETE FROM tasks_tasks t WHERE NOT EXISTS (SELECT 1 FROM tasks_members m WHERE m.task_id = t.id)`);
  return r.rowCount ?? 0;
}

/** The Tasks list the user came from (keeps its tab, sort and search), else the plain list. */
export function listUrl(referer: string | undefined): string {
  try {
    const u = new URL(referer ?? '', 'http://x');
    if (u.pathname !== '/admin/tasks') return '/admin/tasks';
    const keep = new URLSearchParams();
    for (const k of ['view', 'sort', 'q']) {
      const v = u.searchParams.get(k);
      if (v) keep.set(k, v.slice(0, 200));
    }
    const qs = keep.toString();
    return qs ? `/admin/tasks?${qs}` : '/admin/tasks';
  } catch {
    return '/admin/tasks';
  }
}
