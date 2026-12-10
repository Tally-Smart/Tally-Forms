-- Job title for each user (e.g. Project manager, Technician), set by the manager or developer under Users > Edit.
ALTER TABLE users ADD COLUMN job_title text NOT NULL DEFAULT '';
