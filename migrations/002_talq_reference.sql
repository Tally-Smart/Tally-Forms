-- Sign-off & Handover: "TS number" became "TALQ number"; references are SO-TALQ8250-01, -02, ...

-- Last number handed out per reference base (e.g. 'SO-TALQ8250' -> 2).
-- Kept even when submissions are deleted, so a reference is never reused.
CREATE TABLE reference_counters (
  base       text PRIMARY KEY,
  last       integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Existing sign-offs: move the value to the new field name.
UPDATE submissions
   SET data = (data - 'ts_number') || jsonb_build_object('talq_number', data->'ts_number')
 WHERE form_slug = 'signoff-handover' AND data ? 'ts_number';
