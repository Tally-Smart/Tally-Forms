-- Callouts work like a normal form with a Tasks-style card (Jandre, 2026-12-14):
--  * no more client emails (the team email for new callouts stays);
--  * status buttons: New -> Acknowledged -> Scheduled -> In progress -> Completed. Cancelled is gone:
--    old cancelled callouts become Completed, with a line in their history saying so;
--  * progress updates and a discussion, with office users and subcontractors added to the callout.
-- Visit date/time/technician stay (optional). Old history, including client emails sent, is kept.

ALTER TABLE callout_events
  ADD COLUMN kind      text NOT NULL DEFAULT 'status' CHECK (kind IN ('status', 'update', 'message', 'event')),
  ADD COLUMN author_id uuid REFERENCES users(id) ON DELETE SET NULL;

-- People on a callout. Office users see every callout anyway; subcontractors see only the ones they are on.
CREATE TABLE callout_members (
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by      text NOT NULL DEFAULT '',
  added_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (submission_id, user_id)
);
CREATE INDEX callout_members_user ON callout_members(user_id);

ALTER TABLE callouts DROP CONSTRAINT IF EXISTS callouts_status_check;

INSERT INTO callout_events (submission_id, user_name, status, note, kind)
SELECT submission_id, 'Portal update', 'completed', 'Was Cancelled. Cancelled is no longer a callout status, so it is now Completed.', 'status'
  FROM callouts WHERE status = 'cancelled';
UPDATE callouts SET status = 'completed' WHERE status = 'cancelled';

ALTER TABLE callouts ADD CONSTRAINT callouts_status_check
  CHECK (status IN ('new', 'acknowledged', 'scheduled', 'in_progress', 'completed'));
