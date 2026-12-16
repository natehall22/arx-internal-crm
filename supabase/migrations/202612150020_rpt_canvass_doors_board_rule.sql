-- Sisu Phase 1 (2026-12-16, Nathan): Reports count doors the same way as every board and the dashboard.
--
-- rpt_canvass_doors becomes the SQL twin of lib/door-counts.ts `countBoardDoors`:
--  - a door needs a map pin: the knock's lead has lat AND lng;
--  - canvass_knock_is_door_eligible (unchanged) AND never a bulk CSV import (the TS 'pay' purpose);
--  - a return visit counts unless the same rep has a COUNTED knock on the same pin in the previous
--    orgs.settings.sisu.doorRepeatMinutes minutes (whole minutes 0..1440, anything else = 60, same as
--    `doorRepeatMinutes`). The window runs from the last COUNTED knock (10:00, 10:50, 11:10 = 2 doors), so this is a
--    recursive walk per (company, rep, pin) in knock-time order (created_at, id) — the same order as the TS rule.
-- Same columns, same order, same names (CREATE OR REPLACE VIEW keeps the grants and REVOKEs from 202610220010).
-- Known difference: `disposition` is the COUNTED knock's; the TS rule also upgrades a visit to a contact when the
-- return tap made contact. Reports show the result column only, so counts match; the Result text can differ on those
-- rare visits.
--
-- NOT APPLIED. The owner applies it. Until then Reports (dataset `canvass_doors`) keep the old per-knock count
-- (bulk CSV imports and pins without coordinates included, no repeat window).
-- Cost, measured read-only on prod 2026-12-16 with EXPLAIN ANALYZE of this SELECT: ~1.1 s cold (seq scans of
-- canvass_knocks ~11.6k rows and leads ~18k rows), the recursive walk itself ~40 ms. A recursive CTE is not inlined,
-- so a Reports filter on org/date does not reduce that work; revisit (materialize or a stored `is_board_door` flag) if
-- canvass_knocks grows past ~100k rows. Parity: lib/__tests__/sisu-rankings.test.ts reads this file.

CREATE OR REPLACE VIEW rpt_canvass_doors WITH (security_invoker = true) AS
WITH RECURSIVE k AS (
  SELECT
    kn.org_id,
    kn.id,
    kn.created_at,
    kn.user_id,
    kn.lead_id,
    kn.disposition,
    kn.source,
    (CASE
       WHEN (o.settings -> 'sisu' ->> 'doorRepeatMinutes') ~ '^[0-9]+(\.[0-9]+)?$'
        AND (o.settings -> 'sisu' ->> 'doorRepeatMinutes')::numeric <= 1440
       THEN floor((o.settings -> 'sisu' ->> 'doorRepeatMinutes')::numeric)
       ELSE 60
     END) * interval '1 minute' AS repeat_window,
    row_number() OVER (PARTITION BY kn.org_id, kn.user_id, kn.lead_id ORDER BY kn.created_at, kn.id) AS rn
  FROM canvass_knocks kn
  JOIN leads l ON l.id = kn.lead_id
  JOIN orgs o ON o.id = kn.org_id
  WHERE canvass_knock_is_door_eligible(kn.source, kn.disposition)
    AND lower(btrim(COALESCE(kn.source, ''))) <> 'csv_import'
    AND l.lat IS NOT NULL
    AND l.lng IS NOT NULL
),
walk AS (
  SELECT k.*, k.created_at AS last_counted_at, true AS counted
  FROM k
  WHERE k.rn = 1
  UNION ALL
  SELECT
    n.*,
    CASE WHEN n.created_at - w.last_counted_at >= n.repeat_window THEN n.created_at ELSE w.last_counted_at END,
    (n.created_at - w.last_counted_at >= n.repeat_window)
  FROM walk w
  JOIN k n ON n.org_id = w.org_id AND n.user_id = w.user_id AND n.lead_id = w.lead_id AND n.rn = w.rn + 1
)
SELECT
  w.org_id,
  w.id AS knock_id,
  w.created_at AS knocked_at,
  w.user_id,
  u.full_name AS rep,
  w.disposition,
  w.source
FROM walk w
LEFT JOIN users u ON u.id = w.user_id
WHERE w.counted;

-- Rollback (the previous definition, 202610220010 + 202612040010's function):
--   CREATE OR REPLACE VIEW rpt_canvass_doors WITH (security_invoker = true) AS
--   SELECT k.org_id, k.id AS knock_id, k.created_at AS knocked_at, k.user_id, u.full_name AS rep, k.disposition, k.source
--   FROM canvass_knocks k LEFT JOIN users u ON u.id = k.user_id
--   WHERE canvass_knock_is_door_eligible(k.source, k.disposition);
