-- News of the week: general announcements from management to all Tally employees. The manager (and the developer
-- while they have manager rights) posts, edits and deletes them from the Manager portal; every employee sees them
-- in the Employee portal. Subcontractors don't see them. No emails.
CREATE TABLE news_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 150),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  posted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  posted_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  edited_by_name text NOT NULL DEFAULT ''
);
CREATE INDEX news_posts_created ON news_posts(created_at DESC);
