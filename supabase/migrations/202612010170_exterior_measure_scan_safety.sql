-- Exterior measure: keep LiDAR scans from silently overwriting finalized or hand-edited walls (siding scan PR0).
-- Additive and nullable only.
--
-- Deploy order: apply BEFORE the code if you can, but the code tolerates it missing. Without these columns the scan
-- cannot tell a hand edit from a scan, so any wall that already holds numbers asks the rep "Replace?" (conservative),
-- and a retried upload matches walls by name only.

ALTER TABLE job_measure_elevations
  ADD COLUMN IF NOT EXISTS client_face_id UUID,            -- stable wall id sent by the phone (optional)
  ADD COLUMN IF NOT EXISTS lidar_ingested_at TIMESTAMPTZ,  -- last time a scan wrote this wall
  ADD COLUMN IF NOT EXISTS hand_edited_at TIMESTAMPTZ;     -- last time a person changed this wall on the web

-- A phone's wall id is unique inside one report, so a retried upload can never make a second row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_job_measure_elevations_report_client_face
  ON job_measure_elevations(report_id, client_face_id)
  WHERE client_face_id IS NOT NULL;
