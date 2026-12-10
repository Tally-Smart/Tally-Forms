-- Callouts: clients log a callout / service ticket from the public link. Each callout is a normal
-- submission (CO-yymmdd-XXXX, PDF, Excel, email to the people set under Forms & links) plus a
-- tracker row: New -> Scheduled -> In progress -> Completed (or Cancelled). The client is emailed
-- when the callout is received, when it is scheduled and when it is completed.
-- Photos are kept in submission_files (kind 'photo', no pin).

CREATE TABLE callouts (
  submission_id     uuid PRIMARY KEY REFERENCES submissions(id) ON DELETE CASCADE,
  status            text NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new', 'scheduled', 'in_progress', 'completed', 'cancelled')),
  scheduled_date    date,
  scheduled_time    text NOT NULL DEFAULT '',   -- 'HH:MM' or '' (no time given)
  technician        text NOT NULL DEFAULT '',
  updated_at        timestamptz NOT NULL DEFAULT now(),
  status_changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX callouts_status ON callouts(status);

-- Tracker history: every status change, internal note and email sent to the client.
CREATE TABLE callout_events (
  id             bigserial PRIMARY KEY,
  submission_id  uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  at             timestamptz NOT NULL DEFAULT now(),
  user_name      text NOT NULL,
  status         text NOT NULL,
  note           text NOT NULL DEFAULT '',     -- internal, never sent to the client
  client_message text NOT NULL DEFAULT '',     -- included in the client's email
  client_email   text NOT NULL DEFAULT ''      -- '' (none), sent, failed, not_configured
);
CREATE INDEX callout_events_submission ON callout_events(submission_id, at);
