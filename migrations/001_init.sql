CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Backend users. Everyone has the same rights.
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  name          text NOT NULL,
  password_hash text NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ip         text,
  user_agent text
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE audit_log (
  id        bigserial PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  user_name text NOT NULL,
  action    text NOT NULL,
  summary   text NOT NULL,
  detail    jsonb,
  ip        text
);
CREATE INDEX audit_log_at ON audit_log(at DESC);

-- Simple key/value settings (e.g. retention_days).
CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Who gets emailed for each form type.
CREATE TABLE form_recipients (
  form_slug  text PRIMARY KEY,
  emails     text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE submissions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_slug    text NOT NULL,
  reference    text NOT NULL UNIQUE,
  data         jsonb NOT NULL,
  search_text  text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  ip           text,
  user_agent   text,
  pdf_file     text,
  email_status text NOT NULL DEFAULT 'pending',  -- pending | sent | failed | no_recipients | not_configured
  email_error  text,
  emailed_at   timestamptz,
  emailed_to   text[]
);
CREATE INDEX submissions_form_created ON submissions(form_slug, created_at DESC);
CREATE INDEX submissions_search ON submissions USING gin (search_text gin_trgm_ops);
