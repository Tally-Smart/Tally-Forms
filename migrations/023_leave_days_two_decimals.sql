-- Leave days left can hold quarter days and other fractions like 21.75 (Jandre, v0.1.46).
-- numeric(5,1) rounded 21.75 to 21.8; numeric(6,2) keeps two decimals. Existing values are unchanged.
ALTER TABLE employee_profiles ALTER COLUMN leave_days_left TYPE numeric(6,2);
