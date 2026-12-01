-- Exterior measure: keep LiDAR scans from overwriting reviewed or hand-edited walls (siding scan PR0).
-- Additive and nullable only. The code works without it: walls are then matched by name when exactly one row
-- matches, any wall that already holds numbers is treated as protected, and a held-back scan is returned in the
-- upload reply instead of being stored. Apply BEFORE the code to get the stored "new scan available" banner.

ALTER TABLE job_measure_elevations
  ADD COLUMN IF NOT EXISTS client_face_id UUID,          -- stable wall id sent by the phone (optional)
  ADD COLUMN IF NOT EXISTS lidar_ingested_at TIMESTAMPTZ, -- last time a scan wrote this wall
  ADD COLUMN IF NOT EXISTS hand_edited_at TIMESTAMPTZ,    -- last time a person changed this wall on the web
  ADD COLUMN IF NOT EXISTS pending_scan JSONB;            -- a newer scan waiting for Accept / Dismiss

-- A phone's wall id is unique inside one report, so a retried upload can never make a second row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_job_measure_elevations_report_client_face
  ON job_measure_elevations(report_id, client_face_id)
  WHERE client_face_id IS NOT NULL;
