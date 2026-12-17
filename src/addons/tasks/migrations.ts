// Tasks add-on tables. Every table starts with tasks_, and no core table points at them, so the add-on can be
// switched off or removed without touching anything else. remove.ts drops them all.

export const migrations = [
  {
    name: '001_tasks',
    sql: `
CREATE SEQUENCE tasks_number_seq;

CREATE TABLE tasks_tasks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number            integer NOT NULL UNIQUE DEFAULT nextval('tasks_number_seq'),
  -- The creator stays the owner. No assignee = a private to-do that only the owner sees.
  owner_id          uuid REFERENCES users(id) ON DELETE SET NULL,
  owner_name        text NOT NULL,
  assignee_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  assignee_name     text,
  title             text NOT NULL,
  instruction       text NOT NULL DEFAULT '',
  deadline          date,
  priority          text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  job_ref           text NOT NULL DEFAULT '',
  -- Private: open / in_progress / done. Assigned: new / acknowledged / in_progress / feedback / completed.
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'new', 'acknowledged', 'feedback', 'completed')),
  status_by         text,
  status_at         timestamptz,
  resolution        text NOT NULL DEFAULT '',
  resolved_on       date,
  assigned_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
ALTER SEQUENCE tasks_number_seq OWNED BY tasks_tasks.number;

-- Who can see a task: the owner, the assignee and anyone invited. Every query joins on this table.
CREATE TABLE tasks_members (
  task_id       uuid NOT NULL REFERENCES tasks_tasks(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role          text NOT NULL CHECK (role IN ('owner', 'assignee', 'invited')),
  last_read_at  timestamptz,
  added_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, user_id)
);
CREATE INDEX tasks_members_user ON tasks_members(user_id);

-- Progress updates, discussion messages and events (assigned, status changes, invites) in one timeline.
CREATE TABLE tasks_entries (
  id           bigserial PRIMARY KEY,
  task_id      uuid NOT NULL REFERENCES tasks_tasks(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('update', 'message', 'event')),
  author_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  author_name  text NOT NULL,
  body         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tasks_entries_task ON tasks_entries(task_id, created_at);

CREATE TABLE tasks_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id      uuid NOT NULL REFERENCES tasks_tasks(id) ON DELETE CASCADE,
  file_name    text NOT NULL,
  mime         text NOT NULL,
  size         integer NOT NULL,
  bytes        bytea NOT NULL,
  added_by_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  added_by     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tasks_files_task ON tasks_files(task_id, created_at);
`,
  },
  {
    // Push notifications (phone / desktop). Generic wording only; nothing about the task is stored here.
    name: '002_push',
    sql: `
-- One row per browser/device that said yes. The endpoint is the browser's own address for this device.
-- Signing in as someone else on the same device and switching on moves the row to them.
CREATE TABLE tasks_push_subscriptions (
  endpoint      text PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh        text NOT NULL,
  auth          text NOT NULL,
  device        text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_ok_at    timestamptz,
  last_error    text
);
CREATE INDEX tasks_push_subscriptions_user ON tasks_push_subscriptions(user_id);

-- Each person's choices. No row = everything on.
CREATE TABLE tasks_push_prefs (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  muted        boolean NOT NULL DEFAULT false,
  assigned     boolean NOT NULL DEFAULT true,
  invited      boolean NOT NULL DEFAULT true,
  comment      boolean NOT NULL DEFAULT true,
  status       boolean NOT NULL DEFAULT true,
  deadline     boolean NOT NULL DEFAULT true,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    // "Remind me about this task again" (Jandre, 2026-12-17). One reminder per task; setting a new one replaces it.
    // When it goes off, everyone on the task is notified and the task gets its red dot again.
    name: '003_reminders',
    sql: `
ALTER TABLE tasks_tasks
  ADD COLUMN remind_at     timestamptz,
  ADD COLUMN remind_by_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN remind_by     text;
CREATE INDEX tasks_tasks_remind_at ON tasks_tasks(remind_at) WHERE remind_at IS NOT NULL;
ALTER TABLE tasks_push_prefs ADD COLUMN reminder boolean NOT NULL DEFAULT true;
`,
  },
  {
    // Completed tasks count as read (Jandre, 2026-12-17): clear the red dot on tasks that were already completed.
    name: '004_completed_read',
    sql: `
UPDATE tasks_members m SET last_read_at = now() FROM tasks_tasks t WHERE t.id = m.task_id AND t.status IN ('done', 'completed');
`,
  },
  {
    // "Reminder set" status while a reminder waits (Jandre, 2026-12-17); the status before it is kept to go back to.
    name: '005_reminder_status',
    sql: `
ALTER TABLE tasks_tasks DROP CONSTRAINT IF EXISTS tasks_tasks_status_check;
ALTER TABLE tasks_tasks ADD CONSTRAINT tasks_tasks_status_check
  CHECK (status IN ('open', 'in_progress', 'done', 'new', 'acknowledged', 'feedback', 'completed', 'reminder'));
ALTER TABLE tasks_tasks ADD COLUMN status_before_reminder text;
UPDATE tasks_tasks SET status_before_reminder = status, status = 'reminder' WHERE remind_at IS NOT NULL;
`,
  },
];

/** Drops everything the add-on made. Only for removing it for good (see remove.ts). */
export const REMOVE_SQL = `
DROP TABLE IF EXISTS tasks_push_subscriptions, tasks_push_prefs, tasks_files, tasks_entries, tasks_members, tasks_tasks CASCADE;
DROP SEQUENCE IF EXISTS tasks_number_seq;
DELETE FROM schema_migrations WHERE name LIKE 'addon:tasks/%';
DELETE FROM settings WHERE key LIKE 'addon.tasks.%';
`;
