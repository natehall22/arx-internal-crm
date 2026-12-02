-- READ-ONLY. "How many doors did this rep knock" three ways, per rep per week, with Sisu 444 thresholds
-- (400 doors + 4 inspections set in one week). Run in the Supabase SQL editor or:
--   psql "$DATABASE_URL" -v org=<org uuid> -f scripts/door-count-diff.sql   (replace :'org' below if not using psql)
-- Weeks: the company pay week (orgs.settings.payWeek, ARX = Monday-Sunday) AND the Sisu week (Sunday-Saturday,
-- lib/sisu-weekly-doors.ts), both America/New_York, last 8 full weeks + the current week.
--   A knocks_view  = canvass_knocks through canvass_knock_is_door_eligible  -> rpt_canvass_doors: dashboard (org AND
--                    per member), /sisu page + badges, goals scorecard RPCs, reports
--   B knocks_src3  = canvass_knocks with source IN (door_to_door, canvass, door_knock) -> /api/sisu/sync heats,
--                    /api/admin/sisu/accountability, setter ramp gate (lib/sync-setter-ramp-core.ts)
--   C leads_path   = leads created in the week, isCanvassDoorLead, credited via getAttributedCanvassLeadUserId
--                    (the pre-2026-10-22 per-member dashboard / sisu path; only scripts/dashboard-views-compare.ts now)
WITH params AS (SELECT '9089d4ad-f46c-405b-9798-6751d45a7051'::uuid AS org_id,
                       '2026-09-05T04:00:00Z'::timestamptz AS transfer_cutoff),
weeks AS (
  SELECT kind, (ws AT TIME ZONE 'America/New_York') AS ws, ((ws + interval '7 days') AT TIME ZONE 'America/New_York') AS we
  FROM (
    SELECT 'pay_mon_sun' AS kind, date_trunc('week', (now() AT TIME ZONE 'America/New_York')) - (n * interval '7 days') AS ws
    FROM generate_series(0, 8) n
    UNION ALL
    SELECT 'sisu_sun_sat', date_trunc('week', (now() AT TIME ZONE 'America/New_York') + interval '1 day') - interval '1 day' - (n * interval '7 days')
    FROM generate_series(0, 8) n
  ) x
),
a AS (SELECT w.kind, w.ws, k.user_id, count(*) n FROM weeks w JOIN rpt_canvass_doors k
        ON k.org_id = (SELECT org_id FROM params) AND k.knocked_at >= w.ws AND k.knocked_at < w.we GROUP BY 1,2,3),
b AS (SELECT w.kind, w.ws, k.user_id, count(*) n FROM weeks w JOIN canvass_knocks k
        ON k.org_id = (SELECT org_id FROM params) AND k.created_at >= w.ws AND k.created_at < w.we
       WHERE k.source IN ('door_to_door','canvass','door_knock') GROUP BY 1,2,3),
c AS (SELECT w.kind, w.ws,
             CASE WHEN l.ownership_reassigned_at >= (SELECT transfer_cutoff FROM params)
                  THEN coalesce(l.owner_user_id, l.pin_attributed_user_id)
                  ELSE coalesce(l.pin_attributed_user_id, l.owner_user_id) END AS user_id,
             count(*) n
        FROM weeks w JOIN leads l ON l.org_id = (SELECT org_id FROM params) AND l.created_at >= w.ws AND l.created_at < w.we
       WHERE lower(trim(coalesce(l.source,''))) IN ('door_to_door','canvass','door_knock','csv_import')
          OR (l.canvass_disposition IS NOT NULL AND coalesce(l.canvass_disposition,'') <> ''
              AND lower(trim(coalesce(l.source,''))) NOT IN ('web','inbound','call_center','solar_import'))
       GROUP BY 1,2,3),
s AS (SELECT w.kind, w.ws, i.setter_user_id AS user_id, count(*) n FROM weeks w JOIN rpt_inspection_sets i
        ON i.org_id = (SELECT org_id FROM params) AND i.set_at >= w.ws AND i.set_at < w.we GROUP BY 1,2,3),
keys AS (SELECT kind, ws, user_id FROM a UNION SELECT kind, ws, user_id FROM b UNION SELECT kind, ws, user_id FROM c),
r AS (
  SELECT k.kind, (k.ws AT TIME ZONE 'America/New_York')::date AS week_start, u.full_name AS rep, u.active,
         coalesce(a.n,0) knocks_view, coalesce(b.n,0) knocks_src3, coalesce(c.n,0) leads_path, coalesce(s.n,0) sets
  FROM keys k
  LEFT JOIN a USING (kind, ws, user_id) LEFT JOIN b USING (kind, ws, user_id)
  LEFT JOIN c USING (kind, ws, user_id) LEFT JOIN s USING (kind, ws, user_id)
  LEFT JOIN users u ON u.id = k.user_id
)
SELECT *,
  (knocks_view >= 400 AND sets >= 4) AS q444_view,
  (knocks_src3 >= 400 AND sets >= 4) AS q444_src3,
  (leads_path  >= 400 AND sets >= 4) AS q444_leads,
  ((knocks_view >= 400 AND sets >= 4) <> (leads_path >= 400 AND sets >= 4)
   OR (knocks_view >= 400 AND sets >= 4) <> (knocks_src3 >= 400 AND sets >= 4)) AS flag_444_changes
FROM r
WHERE knocks_view + knocks_src3 + leads_path > 0
ORDER BY kind, week_start DESC, knocks_view DESC;
