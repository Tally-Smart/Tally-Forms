-- Leave applications: signed-in staff apply for leave in the backend. Each request waits in review
-- until the manager (exactly one user) accepts or denies it. The employee can cancel while in review.

ALTER TABLE users ADD COLUMN is_manager boolean NOT NULL DEFAULT false;
-- There can be only one manager.
CREATE UNIQUE INDEX users_one_manager ON users ((true)) WHERE is_manager;

CREATE SEQUENCE leave_number_seq;

CREATE TABLE leave_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          integer NOT NULL UNIQUE DEFAULT nextval('leave_number_seq'),
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  employee_name   text NOT NULL,
  employee_email  text NOT NULL,
  leave_type      text NOT NULL CHECK (leave_type IN ('sick', 'vacation', 'family', 'unpaid', 'other')),
  start_date      date NOT NULL,
  end_date        date NOT NULL CHECK (end_date >= start_date),
  days            integer NOT NULL CHECK (days > 0),   -- weekdays from start to end, both included
  reason          text NOT NULL DEFAULT '',
  signature       jsonb NOT NULL,                      -- {type:'drawn',image} or {type:'typed',text}
  short_notice    boolean NOT NULL DEFAULT false,      -- non-sick leave asked for less than 2 days ahead
  status          text NOT NULL DEFAULT 'in_review' CHECK (status IN ('in_review', 'accepted', 'denied', 'cancelled')),
  manager_note    text NOT NULL DEFAULT '',
  decided_by_name text NOT NULL DEFAULT '',
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leave_requests_created ON leave_requests(created_at DESC);
CREATE INDEX leave_requests_user ON leave_requests(user_id, start_date DESC);
ALTER SEQUENCE leave_number_seq OWNED BY leave_requests.number;

-- History: submitted, accepted, denied, cancelled, with the manager's note.
CREATE TABLE leave_events (
  id         bigserial PRIMARY KEY,
  leave_id   uuid NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
  at         timestamptz NOT NULL DEFAULT now(),
  user_name  text NOT NULL,
  status     text NOT NULL,
  note       text NOT NULL DEFAULT ''
);
CREATE INDEX leave_events_leave ON leave_events(leave_id, at);
