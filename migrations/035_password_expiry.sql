-- Passwords expire (Jandre, 12 Dec 2026): everyone must choose a new password at their next sign-in, and again
-- every 30 days (PASSWORD_MAX_AGE_DAYS). NULL = never changed by the user themself (existing accounts, new
-- accounts and passwords reset by the Manager or developer), so they are asked at their next sign-in.
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;
-- Set at sign-in when the password is due, so a sign-in that is already open is never interrupted mid-way.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
