-- Suggestion box: employees post ideas or concerns from the Employee portal; only the manager sees them and
-- can leave comments back. A suggestion can be sent anonymously: the sender is still stored (so they can
-- see it and the manager's comments in their own portal) but their name is never shown to the manager.

CREATE SEQUENCE box_suggestion_number_seq;

CREATE TABLE box_suggestions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          integer NOT NULL UNIQUE DEFAULT nextval('box_suggestion_number_seq'),
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  employee_name   text NOT NULL,
  employee_email  text NOT NULL,
  anonymous       boolean NOT NULL DEFAULT false,
  category        text NOT NULL,
  title           text NOT NULL,
  body            text NOT NULL,
  status          text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'considering', 'planned', 'done', 'declined')),
  seen_at         timestamptz,                         -- when the manager first opened it
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX box_suggestions_created ON box_suggestions(created_at DESC);
CREATE INDEX box_suggestions_user ON box_suggestions(user_id, created_at DESC);
ALTER SEQUENCE box_suggestion_number_seq OWNED BY box_suggestions.number;

-- The manager's comments back to the employee (and status changes).
CREATE TABLE box_comments (
  id            bigserial PRIMARY KEY,
  suggestion_id uuid NOT NULL REFERENCES box_suggestions(id) ON DELETE CASCADE,
  author_name   text NOT NULL,
  body          text NOT NULL DEFAULT '',
  status        text,                                  -- the status it was moved to, if it changed
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX box_comments_suggestion ON box_comments(suggestion_id, created_at);
