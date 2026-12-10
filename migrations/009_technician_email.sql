-- Sign-off and Training Register: the technician may fill in their own email address
-- (technician_email in the form data). They are emailed a DRAFT copy when they submit from the
-- public link, and the final copy when a project manager makes the final submit.
-- Each email to the technician is logged here: [{kind:'draft'|'final', to, status, error?, at}].
ALTER TABLE submissions ADD COLUMN tech_emails jsonb NOT NULL DEFAULT '[]'::jsonb;
