-- Callouts: a count of new callouts on the tab, and push notifications (Jandre, 2026-12-17).
--
-- Push notifications used to belong to the Tasks add-on. Callouts are part of the core and subcontractors get
-- them too, so the list of devices moves to the core. Each device keeps working: the rows and the signing keys
-- are copied over (same keys, so phones don't have to switch on again). The old Tasks table is left as it was,
-- so going back to v0.1.114 still works. Task choices (which task events) stay in the Tasks add-on.

CREATE TABLE push_subscriptions (
  endpoint      text PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh        text NOT NULL,
  auth          text NOT NULL,
  device        text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_ok_at    timestamptz,
  last_error    text
);
CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);

DO $$
BEGIN
  IF to_regclass('public.tasks_push_subscriptions') IS NOT NULL THEN
    EXECUTE 'INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, device, created_at, last_ok_at, last_error)
             SELECT endpoint, user_id, p256dh, auth, device, created_at, last_ok_at, last_error FROM tasks_push_subscriptions
             ON CONFLICT (endpoint) DO NOTHING';
  END IF;
END $$;

INSERT INTO settings (key, value) SELECT 'push.vapid', value FROM settings WHERE key = 'addon.tasks.vapid'
ON CONFLICT (key) DO NOTHING;

-- Callout notification choices per person. No row = everything on.
CREATE TABLE callout_push_prefs (
  user_id       uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  muted         boolean NOT NULL DEFAULT false,
  new_callout   boolean NOT NULL DEFAULT true,
  changes       boolean NOT NULL DEFAULT true,
  only_mine     boolean NOT NULL DEFAULT false,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- When each person last opened each callout. A callout counts as new for someone when something happened on it
-- (by someone else) after they last opened it. Counting starts now: older callouts don't light up the tab.
CREATE TABLE callout_reads (
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (submission_id, user_id)
);
CREATE INDEX callout_reads_user ON callout_reads(user_id);
CREATE INDEX callout_events_sub_at ON callout_events(submission_id, at);

INSERT INTO settings (key, value) VALUES ('callouts.reads_since', to_jsonb(now())) ON CONFLICT (key) DO NOTHING;
