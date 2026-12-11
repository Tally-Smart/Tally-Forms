-- Super Manager + Manager Portal Rights (Jandre, 11 Dec 2026).
-- One Super Manager with every right, above the (up to 3) managers. The Super Manager chooses which Manager portal
-- cards each manager may open; a card a manager may NOT open is stored here (nothing stored = every card, so
-- existing managers keep all their rights until the Super Manager unticks something).
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_super_manager boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS users_one_super_manager ON users (is_super_manager) WHERE is_super_manager;

CREATE TABLE IF NOT EXISTS manager_card_off (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card text NOT NULL,
  PRIMARY KEY (user_id, card)
);

-- Who each card's emails go to, when the Super Manager changes it. No row = the default: the Super Manager plus
-- every manager ticked for that card.
CREATE TABLE IF NOT EXISTS manager_card_email (
  card text PRIMARY KEY,
  emails text[] NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
