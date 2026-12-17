-- A Manager or Portal Admin can add a leave request for an employee who can't use the portal (Jandre, 2026-12-17).
-- added_by_name is who added it and signed on the employee's behalf; empty when the employee applied themselves.
ALTER TABLE leave_requests ADD COLUMN added_by_name text NOT NULL DEFAULT '';
