-- Site Report photos: when and where each photo was taken (v0.1.18).
-- Read from the photo's own EXIF data where it has it, otherwise the phone's clock and GPS when the
-- photo was added. The *_source columns say which, so the report can say so too.
ALTER TABLE submission_files
  ADD COLUMN taken_at      timestamptz,
  ADD COLUMN taken_source  text CHECK (taken_source IN ('photo', 'device', 'file')),
  ADD COLUMN lat           double precision CHECK (lat BETWEEN -90 AND 90),
  ADD COLUMN lng           double precision CHECK (lng BETWEEN -180 AND 180),
  ADD COLUMN geo_accuracy  real CHECK (geo_accuracy >= 0),
  ADD COLUMN geo_source    text CHECK (geo_source IN ('photo', 'device'));
