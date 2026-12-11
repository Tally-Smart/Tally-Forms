-- Up to 3 managers instead of exactly one (Jandre, 11 Dec 2026). The unique "one manager" index goes; the app
-- now allows at most 3 (MAX_MANAGERS in src/leave/model.ts) and always keeps at least one.
DROP INDEX IF EXISTS users_one_manager;
