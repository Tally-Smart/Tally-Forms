-- Who each Manager portal card's emails go to (Jandre, 11 Dec 2026): a list of users the Manager picks per card.
-- Nobody by default, not even the Manager. Ticking a Portal Admin for a card adds them in the rights page; they
-- can be taken off again (access without emails). Replaces manager_card_email (v0.1.66), kept for rollback.
CREATE TABLE IF NOT EXISTS manager_card_recipient (
  card text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (card, user_id)
);
