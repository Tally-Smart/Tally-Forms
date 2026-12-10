-- Overtime requests: signed-in staff ask for (or claim) overtime in the Employee portal. Like leave,
-- each request waits in review until the manager accepts or denies it. One request can cover several days.

CREATE SEQUENCE overtime_number_seq;

CREATE TABLE overtime_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          integer NOT NULL UNIQUE DEFAULT nextval('overtime_number_seq'),
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  employee_name   text NOT NULL,
  employee_email  text NOT NULL,
  project         text NOT NULL,                       -- project or job it is for
  job_ref         text NOT NULL DEFAULT '',            -- optional TALQ / job number
  work_done       text NOT NULL,                       -- what work was (or will be) done, and why
  minutes         integer NOT NULL CHECK (minutes > 0), -- total of all the days, breaks taken off
  signature       jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'in_review' CHECK (status IN ('in_review', 'accepted', 'denied', 'cancelled')),
  manager_note    text NOT NULL DEFAULT '',
  decided_by_name text NOT NULL DEFAULT '',
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX overtime_requests_created ON overtime_requests(created_at DESC);
CREATE INDEX overtime_requests_user ON overtime_requests(user_id, created_at DESC);
ALTER SEQUENCE overtime_number_seq OWNED BY overtime_requests.number;

-- One line per day worked. A shift that ends before it starts runs past midnight.
CREATE TABLE overtime_days (
  id            bigserial PRIMARY KEY,
  overtime_id   uuid NOT NULL REFERENCES overtime_requests(id) ON DELETE CASCADE,
  pos           integer NOT NULL,
  work_date     date NOT NULL,
  start_time    text NOT NULL,                         -- HH:MM
  end_time      text NOT NULL,                         -- HH:MM
  break_minutes integer NOT NULL DEFAULT 0 CHECK (break_minutes >= 0),
  minutes       integer NOT NULL CHECK (minutes > 0),
  rate          text NOT NULL CHECK (rate IN ('1.5', '2')), -- for information: 2x on Sundays and public holidays
  day_note      text NOT NULL DEFAULT ''               -- e.g. the public holiday's name
);
CREATE INDEX overtime_days_request ON overtime_days(overtime_id, pos);
CREATE INDEX overtime_days_date ON overtime_days(work_date);

CREATE TABLE overtime_events (
  id          bigserial PRIMARY KEY,
  overtime_id uuid NOT NULL REFERENCES overtime_requests(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  user_name   text NOT NULL,
  status      text NOT NULL,
  note        text NOT NULL DEFAULT ''
);
CREATE INDEX overtime_events_request ON overtime_events(overtime_id, at);
