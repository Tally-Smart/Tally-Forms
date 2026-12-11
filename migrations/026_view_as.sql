-- Developer "View as": the developer can preview the portal as a Manager, Tally Employee or Subcontractor.
-- Kept per sign-in, so it ends on sign-out. NULL = their own (developer) view. Preview only: while set,
-- the server refuses every change (see registerAuth in src/auth.ts).
ALTER TABLE sessions ADD COLUMN view_as text CHECK (view_as IN ('manager', 'employee', 'subcontractor'));
