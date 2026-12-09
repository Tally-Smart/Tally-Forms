-- Site Report: a technician starts a report from the public link, uploads drawings, walks the
-- site taking photos and pins each photo on a drawing. The report stays editable (status 'draft')
-- through its private edit link until the technician makes the final submit; only then is the
-- PDF made, the report added to Excel and emailed.

-- Private link to the report: /f/site-report/<edit_token>. Editable while status = 'draft';
-- after the final submit it shows the finished report and its PDF.
ALTER TABLE submissions ADD COLUMN edit_token text UNIQUE;

-- Drawings and photos, kept in the database so they are part of every database backup.
CREATE TABLE submission_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('drawing', 'photo')),
  position      integer NOT NULL,
  name          text NOT NULL DEFAULT '',
  mime          text NOT NULL,
  width         integer NOT NULL,
  height        integer NOT NULL,
  bytes         bytea NOT NULL,
  description   text NOT NULL DEFAULT '',
  -- Where a photo was taken: a drawing of the same report and a point on it (0..1 across and down).
  pin_drawing   uuid REFERENCES submission_files(id) ON DELETE SET NULL,
  pin_x         real CHECK (pin_x BETWEEN 0 AND 1),
  pin_y         real CHECK (pin_y BETWEEN 0 AND 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX submission_files_submission ON submission_files(submission_id, kind, position);
