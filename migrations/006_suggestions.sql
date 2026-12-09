-- Suggestions: signed-in colleagues suggest a new form or a change to an existing one.
-- The developer (exactly one user) tracks each suggestion through to Implemented or Declined.

ALTER TABLE users ADD COLUMN is_developer boolean NOT NULL DEFAULT false;
-- There can be only one developer.
CREATE UNIQUE INDEX users_one_developer ON users ((true)) WHERE is_developer;

CREATE SEQUENCE suggestion_number_seq;

CREATE TABLE suggestions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number            integer NOT NULL UNIQUE DEFAULT nextval('suggestion_number_seq'),
  kind              text NOT NULL CHECK (kind IN ('new_form', 'change')),
  form_name         text,                 -- which form a change is about
  title             text NOT NULL,
  description       text NOT NULL,
  priority          text NOT NULL CHECK (priority IN ('Low', 'Medium', 'High')),
  status            text NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new', 'under_review', 'planned', 'in_progress', 'implemented', 'declined')),
  developer_note    text NOT NULL DEFAULT '',
  released_in       text NOT NULL DEFAULT '',  -- e.g. v0.1.11
  submitted_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  submitted_by_name text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  status_changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX suggestions_created ON suggestions(created_at DESC);
ALTER SEQUENCE suggestion_number_seq OWNED BY suggestions.number;

-- Screenshots, kept in the database so they are part of every database backup.
CREATE TABLE suggestion_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  suggestion_id uuid NOT NULL REFERENCES suggestions(id) ON DELETE CASCADE,
  position      integer NOT NULL,
  name          text NOT NULL,
  mime          text NOT NULL,
  bytes         bytea NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX suggestion_files_suggestion ON suggestion_files(suggestion_id, position);

-- Tracker history: every status change and developer note.
CREATE TABLE suggestion_events (
  id            bigserial PRIMARY KEY,
  suggestion_id uuid NOT NULL REFERENCES suggestions(id) ON DELETE CASCADE,
  at            timestamptz NOT NULL DEFAULT now(),
  user_name     text NOT NULL,
  status        text NOT NULL,
  note          text NOT NULL DEFAULT '',
  released_in   text NOT NULL DEFAULT ''
);
CREATE INDEX suggestion_events_suggestion ON suggestion_events(suggestion_id, at);
