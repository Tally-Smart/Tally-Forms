-- Leave dates, from v0.1.30 (Jandre's rule): the start date is the last day at work and the end date is the
-- day back at work, so the days off are the working days in between. Requests made before this keep the old
-- meaning (both dates were days off): date_rule tells them apart, and off_start/off_end hold the days
-- actually off for both.
ALTER TABLE leave_requests ADD COLUMN date_rule text NOT NULL DEFAULT 'inclusive' CHECK (date_rule IN ('inclusive', 'between'));
ALTER TABLE leave_requests ADD COLUMN off_start date;
ALTER TABLE leave_requests ADD COLUMN off_end date;
UPDATE leave_requests SET off_start = start_date, off_end = end_date;
ALTER TABLE leave_requests ALTER COLUMN off_start SET NOT NULL;
ALTER TABLE leave_requests ALTER COLUMN off_end SET NOT NULL;
ALTER TABLE leave_requests ALTER COLUMN date_rule SET DEFAULT 'between';
CREATE INDEX leave_requests_off ON leave_requests(off_start, off_end);

-- Leave days left is now counted down automatically: employee_profiles.leave_days_left is the balance the
-- manager set (at leave_days_updated_at), and accepted leave decided after that is taken off it.
COMMENT ON COLUMN employee_profiles.leave_days_left IS 'Balance set by the manager at leave_days_updated_at; accepted leave decided later is subtracted when shown';
