-- Job cards linked to a callout (Jandre, 2026-12-14): on a callout, office users search the submitted
-- Sign-off & Handover forms (job cards) by reference and link the matching one(s). The callout then shows
-- a link to each job card and its PDF. Deleting either submission removes the link.

CREATE TABLE callout_jobcards (
  callout_id  uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  jobcard_id  uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  linked_by   text NOT NULL DEFAULT '',
  linked_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (callout_id, jobcard_id)
);
CREATE INDEX callout_jobcards_jobcard ON callout_jobcards(jobcard_id);
