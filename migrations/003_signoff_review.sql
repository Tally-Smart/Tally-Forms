-- Sign-off & Handover: technician submissions wait for a project manager to review.
--   status 'review': saved with a provisional reference (SO-DRAFT-261209-AB12), no PDF, no email
--   status 'final' : reference SO-TALQ8250-01, PDF made, in Excel, ready to email
ALTER TABLE submissions ADD COLUMN status text NOT NULL DEFAULT 'final';
ALTER TABLE submissions ADD COLUMN finalised_at timestamptz;
ALTER TABLE submissions ADD COLUMN finalised_by text;
CREATE INDEX submissions_status ON submissions(status) WHERE status <> 'final';

-- The TALQ number on sign-offs is now kept as just the number ("TALQ8250" -> "8250").
-- References are unchanged.
UPDATE submissions
   SET data = jsonb_set(data, '{talq_number}', to_jsonb(substring(data->>'talq_number' from 5)))
 WHERE form_slug = 'signoff-handover' AND data->>'talq_number' ~ '^TALQ[0-9]+$';
