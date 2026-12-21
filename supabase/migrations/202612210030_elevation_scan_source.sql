-- Exterior measure: remember where a wall's numbers came from (siding scan data-loss fix, 2026-12-21).
-- Additive and nullable only. NOT APPLIED. The code tolerates it missing (the columns are dropped from the write and
-- the web badge falls back to lidar_ingested_at / hand_edited_at), so apply whenever convenient.

ALTER TABLE job_measure_elevations
  ADD COLUMN IF NOT EXISTS scan_source TEXT CHECK (scan_source IN ('lidar', 'scan')),  -- phone: ARKit depth vs camera only
  ADD COLUMN IF NOT EXISTS scan_confidence NUMERIC(4, 3),                               -- phone: 0..1 confidence for the wall
  ADD COLUMN IF NOT EXISTS renamed_at TIMESTAMPTZ;                                     -- a person renamed the wall after its last scan (numbers untouched)
