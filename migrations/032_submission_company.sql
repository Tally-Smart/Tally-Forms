-- v0.1.59: forms for each company in the Tally Solutions group (Tally Solutions, Amabutho,
-- TS Networking). Every submission records which company's form it came from. Existing rows are
-- all Tally Solutions.
ALTER TABLE submissions ADD COLUMN company text NOT NULL DEFAULT 'tally-solutions';
CREATE INDEX submissions_form_company ON submissions(form_slug, company, created_at DESC);
