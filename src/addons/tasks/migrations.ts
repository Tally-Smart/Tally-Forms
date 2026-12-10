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
];

/** Drops everything the add-on made. Only for removing it for good (see remove.ts). */
export const REMOVE_SQL = `
DROP TABLE IF EXISTS tasks_files, tasks_entries, tasks_members, tasks_tasks CASCADE;
DROP SEQUENCE IF EXISTS tasks_number_seq;
DELETE FROM schema_migrations WHERE name LIKE 'addon:tasks/%';
DELETE FROM settings WHERE key = 'addon.tasks.enabled';
`;
