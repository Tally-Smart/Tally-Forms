-- Backend sign-ins end after a few minutes without activity (SESSION_IDLE_MINUTES, default 5).
-- last_seen_at is the time of the user's last request or "still here" ping.
ALTER TABLE sessions ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
