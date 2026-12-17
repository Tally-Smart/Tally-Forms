-- Callouts get the same statuses as Tasks (Jandre, 2026-12-17): Acknowledged, In progress, Feedback required,
-- Completed, and Reminder set while a "Remind me" is waiting (it goes back to the status before it).
-- Scheduled is gone: scheduled callouts become Acknowledged, with a line in their history saying so.
-- The visit date, time and technician stay as they were.

ALTER TABLE callouts
  ADD COLUMN remind_at              timestamptz,
  ADD COLUMN remind_by_id           uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN remind_by              text,
  ADD COLUMN status_before_reminder text;
CREATE INDEX callouts_remind_at ON callouts(remind_at) WHERE remind_at IS NOT NULL;

ALTER TABLE callouts DROP CONSTRAINT IF EXISTS callouts_status_check;

INSERT INTO callout_events (submission_id, user_name, status, note, kind)
SELECT submission_id, 'Portal update', 'acknowledged', 'Was Scheduled. Scheduled is no longer a callout status, so it is now Acknowledged. The visit details are kept.', 'status'
  FROM callouts WHERE status = 'scheduled';
UPDATE callouts SET status = 'acknowledged' WHERE status = 'scheduled';

ALTER TABLE callouts ADD CONSTRAINT callouts_status_check
  CHECK (status IN ('new', 'acknowledged', 'in_progress', 'feedback', 'completed', 'reminder'));
