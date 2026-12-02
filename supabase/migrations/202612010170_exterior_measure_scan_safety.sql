-- Exterior measure: keep LiDAR scans from overwriting reviewed or hand-edited walls (siding scan PR0).
-- Additive and nullable only.
--
-- DEPLOY ORDER: APPLY THIS MIGRATION BEFORE THE CODE. It is a hard step, not an optimisation. Without it a scan of a
-- wall that already holds numbers cannot be stored as "new scan available", so the upload answers 409 "nothing was
-- written" (the phone shows that message) instead of silently saving nothing. First scans of blank walls still work.

ALTER TABLE job_measure_elevations
  ADD COLUMN IF NOT EXISTS client_face_id UUID,          -- stable wall id sent by the phone (optional)
  ADD COLUMN IF NOT EXISTS lidar_ingested_at TIMESTAMPTZ, -- last time a scan wrote this wall
  ADD COLUMN IF NOT EXISTS hand_edited_at TIMESTAMPTZ,    -- last time a person changed this wall on the web
  ADD COLUMN IF NOT EXISTS pending_scan JSONB;            -- a newer scan waiting for Accept / Dismiss

-- Walls a scan found that a reviewed/final report does not have yet: [{id, name, values, openings, received_at, ...}]
-- waiting for "Add wall / Ignore" on the web review page.
ALTER TABLE job_measure_reports
  ADD COLUMN IF NOT EXISTS pending_walls JSONB;

-- A phone's wall id is unique inside one report, so a retried upload can never make a second row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_job_measure_elevations_report_client_face
  ON job_measure_elevations(report_id, client_face_id)
  WHERE client_face_id IS NOT NULL;
