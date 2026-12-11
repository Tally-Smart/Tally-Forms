-- Monthly leave accrual (Jandre, 11 Dec 2026): when the manager sets Leave days left, they also pick the date the
-- next 1.75 days is added. From then on 1.75 days is added on that day every month (shown, not stored: the balance
-- is worked out when read). Saving a new balance and date starts afresh. NULL = no monthly top-up for this person.
ALTER TABLE employee_profiles ADD COLUMN IF NOT EXISTS leave_accrual_from date;
