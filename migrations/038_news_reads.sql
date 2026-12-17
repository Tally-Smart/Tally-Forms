-- News read per person (Jandre, 2026-12-17): a post shows "New" only to people who haven't seen it yet.
-- Opening the News dropdown on the Employee portal marks the posts shown there as read for that person,
-- and opening All news marks every post on it as read. Deleting the post or the user removes the rows.
CREATE TABLE news_reads (
  news_id uuid NOT NULL REFERENCES news_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (news_id, user_id)
);
CREATE INDEX news_reads_user ON news_reads(user_id);
