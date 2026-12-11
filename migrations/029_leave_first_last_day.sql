-- Leave dates, from v0.1.55 (Jandre's rule, 11 Dec 2026): the start date is the FIRST DAY OF LEAVE and the end
-- date the LAST DAY OF LEAVE, both counted. Requests made with the v0.1.30 form (last day at work / back at
-- work on) are converted so they mean the same leave: the first and last working day off, which off_start and
-- off_end already hold. The old dates are written into each request's history so nothing is lost.
INSERT INTO leave_events (leave_id, user_name, status, note)
SELECT id, 'System', status,
       'Dates changed to the new form: first day of leave ' || trim(to_char(off_start, 'Dy FMDD Mon YYYY')) ||
       ', last day of leave ' || trim(to_char(off_end, 'Dy FMDD Mon YYYY')) ||
       ' (was: last day at work ' || trim(to_char(start_date, 'Dy FMDD Mon YYYY')) ||
       ', back at work ' || trim(to_char(end_date, 'Dy FMDD Mon YYYY')) || ')'
  FROM leave_requests WHERE date_rule = 'between';
UPDATE leave_requests SET start_date = off_start, end_date = off_end, date_rule = 'inclusive' WHERE date_rule = 'between';
ALTER TABLE leave_requests ALTER COLUMN date_rule SET DEFAULT 'inclusive';

-- Employees can edit their own requests; an edit sends the request back to In review. When an accepted request
-- that the manager's Leave days left already allowed for (accepted before the balance was set) is edited,
-- balance_offset keeps those days so they are not taken off a second time when it is accepted again.
ALTER TABLE leave_requests ADD COLUMN balance_offset numeric(6,2) NOT NULL DEFAULT 0;
COMMENT ON COLUMN leave_requests.balance_offset IS 'Days of this request already allowed for in the Leave days left balance (set when an accepted request is edited)';
