-- Training Register: same project manager review as Sign-off (see 003).
-- The TALQ number is now kept as just the number ("TALQ8250" -> "8250"). References are unchanged.
UPDATE submissions
   SET data = jsonb_set(data, '{talq_number}', to_jsonb(substring(data->>'talq_number' from 5)))
 WHERE form_slug = 'training-register' AND data->>'talq_number' ~ '^TALQ[0-9]+$';
