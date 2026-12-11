-- Personal claims: employees claim back money they spent from their own account. They use the same table as
-- credit card slips (same fields, photos in card_slip_files), with record_type 'claim', their own numbering
-- (PC-001) and a manager decision: in review -> approved / declined -> paid (or cancelled by the employee).
-- Credit card slips can now be edited by the employee until the manager has checked them, and the card machine
-- slip photo is optional.

ALTER TABLE card_slips ADD COLUMN record_type text NOT NULL DEFAULT 'card' CHECK (record_type IN ('card', 'claim'));
ALTER TABLE card_slips ALTER COLUMN card_last4 DROP NOT NULL;
ALTER TABLE card_slips DROP CONSTRAINT IF EXISTS card_slips_card_last4_check;
ALTER TABLE card_slips ADD CONSTRAINT card_slips_card_last4_check CHECK (
  (record_type = 'card' AND card_last4 ~ '^[0-9]{4}$') OR (record_type = 'claim' AND card_last4 IS NULL));

-- Numbers are per type: CS-001… for slips, PC-001… for claims.
ALTER TABLE card_slips DROP CONSTRAINT IF EXISTS card_slips_number_key;
ALTER TABLE card_slips ADD CONSTRAINT card_slips_type_number_key UNIQUE (record_type, number);
CREATE SEQUENCE claim_number_seq;

-- Claims only.
ALTER TABLE card_slips ADD COLUMN status text CHECK (status IS NULL OR status IN ('in_review', 'approved', 'declined', 'paid', 'cancelled'));
ALTER TABLE card_slips ADD CONSTRAINT card_slips_status_check2 CHECK ((record_type = 'claim') = (status IS NOT NULL));
ALTER TABLE card_slips ADD COLUMN manager_note text NOT NULL DEFAULT '';
ALTER TABLE card_slips ADD COLUMN decided_by_name text NOT NULL DEFAULT '';
ALTER TABLE card_slips ADD COLUMN decided_at timestamptz;
ALTER TABLE card_slips ADD COLUMN paid_by_name text NOT NULL DEFAULT '';
ALTER TABLE card_slips ADD COLUMN paid_at timestamptz;
ALTER TABLE card_slips ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX card_slips_type ON card_slips(record_type, tx_date DESC);
