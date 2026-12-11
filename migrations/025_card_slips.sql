-- Credit card slips: employees who hold a company credit card log each purchase in the Employee portal
-- (date, card, TALQ/TS number, project, amount incl. VAT, supplier, fuel or other items) with photos of the
-- invoice and the card machine slip. Each employee sees only their own; the manager sees everyone's.

-- Who holds a company card, and the last 4 digits of each card they hold (set by the manager).
CREATE TABLE card_holders (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  cards      text[] NOT NULL DEFAULT '{}',
  updated_by text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE SEQUENCE card_slip_number_seq;

CREATE TABLE card_slips (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          integer NOT NULL UNIQUE DEFAULT nextval('card_slip_number_seq'),
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  employee_name   text NOT NULL,
  employee_email  text NOT NULL,
  card_last4      text NOT NULL CHECK (card_last4 ~ '^[0-9]{4}$'),
  tx_date         date NOT NULL,
  job_ref         text NOT NULL,                       -- TALQ / TS number
  project         text NOT NULL,
  amount_cents    integer NOT NULL CHECK (amount_cents > 0), -- Rand value incl. VAT, in cents
  supplier        text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('fuel', 'other')),
  vehicle         text NOT NULL DEFAULT '',            -- fuel: make of vehicle / registration
  odo             integer CHECK (odo IS NULL OR odo >= 0), -- fuel: ODO reading (km)
  items           text NOT NULL DEFAULT '',            -- what was bought or booked
  no_card_slip    boolean NOT NULL DEFAULT false,      -- paid online, so there is no card machine slip
  checked         boolean NOT NULL DEFAULT false,      -- the manager ticked it off against the statement
  checked_by_name text NOT NULL DEFAULT '',
  checked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX card_slips_tx ON card_slips(tx_date DESC, number DESC);
CREATE INDEX card_slips_user ON card_slips(user_id, tx_date DESC);
ALTER SEQUENCE card_slip_number_seq OWNED BY card_slips.number;

CREATE TABLE card_slip_files (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slip_id   uuid NOT NULL REFERENCES card_slips(id) ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('invoice', 'slip')),
  pos       integer NOT NULL,
  name      text NOT NULL,
  mime      text NOT NULL,
  size      integer NOT NULL,
  bytes     bytea NOT NULL
);
CREATE INDEX card_slip_files_slip ON card_slip_files(slip_id, kind, pos);
