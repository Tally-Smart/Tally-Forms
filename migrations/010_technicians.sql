-- Technicians: their own backend sign-in that only reaches Site Reports, and only the reports
-- they started. Everyone else stays a normal user ('user') with the same rights as before.
ALTER TABLE users ADD COLUMN role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'technician'));

-- Who started a site report in the backend. Reports from the old public link have none.
ALTER TABLE submissions ADD COLUMN owner_id uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX submissions_owner ON submissions(owner_id, created_at DESC) WHERE owner_id IS NOT NULL;
