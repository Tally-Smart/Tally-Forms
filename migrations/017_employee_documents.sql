-- Employee documents: the employee uploads their CV; the manager uploads the employment contract and adds
-- official warnings (with an optional signed copy). Only the employee and the manager see them.

CREATE TABLE employee_documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('cv', 'contract', 'warning')),
  title        text NOT NULL DEFAULT '',
  -- Warnings: level, date issued and what it was for.
  level        text CHECK (level IN ('verbal', 'written', 'final')),
  issued_on    date,
  details      text NOT NULL DEFAULT '',
  -- The file (optional for a warning).
  file_name    text,
  mime         text,
  size         integer,
  bytes        bytea,
  added_by     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX employee_documents_user ON employee_documents(user_id, kind, created_at DESC);
