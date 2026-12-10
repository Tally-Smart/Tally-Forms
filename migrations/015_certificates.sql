-- Subcontractor portal: technicians upload their certificates (PDF). Only the technician and the
-- manager see them. Personal information reuses employee_profiles (one row per user, any role).

CREATE TABLE certificates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       text NOT NULL,
  expires_on  date,
  file_name   text NOT NULL,
  size        integer NOT NULL,
  bytes       bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX certificates_user ON certificates(user_id, created_at DESC);
