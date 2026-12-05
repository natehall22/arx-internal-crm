-- Crew labor cost by WORK DAY, for jobs and for visits with no job (lib/time-tracking-db.ts syncTimeFeeds, the ONE writer).
--
-- Before: the time clock wrote ONE job_cost_lines row per job per pay week, dated the week ending; visits with no job were not
-- costed at all, so lawn / cleaning companies showed plan revenue with no labor in Reports -> Profit by division.
-- After:
--   1. job_cost_lines: one clock line per job per work day (company time zone), dated that day; time_week_ending still names
--      the pay week. The unique key becomes (job_id, time_week_ending, incurred_on). New nullable column time_unpriced_seconds:
--      clocked seconds of people with no pay rate (costed $0, never silently dropped).
--   2. visit_labor_costs (NEW): the same cost for a visit (work_orders) with no job, one row per visit per pay week per work day.
--      A visit that belongs to a job is costed to the job only (never both). Service role only (RLS on, no policies, like
--      time_entries): read only through the report runner, which adds the org filter and the reports:financials gate.
--
-- Deploy order: apply BEFORE or AFTER the code, both are safe. Without this migration the code keeps the old weekly line and
-- skips visits (it probes visit_labor_costs on every sync). With it and the old code, the old code still writes one weekly line.
-- Lines written before this change (one per week, dated the week ending) are replaced by day lines on the next re-sync of their
-- week; release_backups.clock_labor_daily (below) + scripts/clock-labor-daily-resync.ts re-date the ones left, reversibly.
--
-- Rollback: drop table public.visit_labor_costs; drop index job_cost_lines_time_day_once; recreate job_cost_lines_time_week_once
-- (only after archiving all but one clock line per job and week); alter table job_cost_lines drop column time_unpriced_seconds.

-- ---- 1. Job lines by day ---------------------------------------------------------------------------------------------------
ALTER TABLE public.job_cost_lines ADD COLUMN IF NOT EXISTS time_unpriced_seconds integer NULL;
COMMENT ON COLUMN public.job_cost_lines.time_unpriced_seconds IS
  'Time clock lines only: clocked seconds on this job and day of people with no pay rate (not in amount). NULL on every other line.';
COMMENT ON COLUMN public.job_cost_lines.time_week_ending IS
  'Set only on lines written by the time clock feed (source time_entries): the pay week (cutoff date) the labor belongs to. The line itself is one work day (incurred_on).';

CREATE UNIQUE INDEX IF NOT EXISTS job_cost_lines_time_day_once ON public.job_cost_lines (job_id, time_week_ending, incurred_on)
  WHERE time_week_ending IS NOT NULL;
DROP INDEX IF EXISTS public.job_cost_lines_time_week_once;

-- ---- 2. Visit labor cost ---------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.visit_labor_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  work_order_id uuid NOT NULL REFERENCES public.work_orders(id) ON DELETE CASCADE,
  -- The pay week (cutoff date, company time zone) the time belongs to; a day can straddle two weeks when the cutoff is mid-day.
  week_ending date NOT NULL,
  -- The company-time-zone day the time was worked.
  work_date date NOT NULL,
  amount numeric(12, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  -- Priced seconds (measured + allocated) and the allocated part (day-clock time no stop covers, shared over the day's stops).
  seconds integer NOT NULL DEFAULT 0 CHECK (seconds >= 0),
  allocated_seconds integer NOT NULL DEFAULT 0 CHECK (allocated_seconds >= 0),
  -- Seconds of people with no pay rate: not in amount, reported as "Crew hours not costed - no pay rate".
  unpriced_seconds integer NOT NULL DEFAULT 0 CHECK (unpriced_seconds >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visit_labor_costs_once UNIQUE (org_id, work_order_id, week_ending, work_date)
);
CREATE INDEX IF NOT EXISTS visit_labor_costs_org_day_idx ON public.visit_labor_costs (org_id, work_date);
CREATE INDEX IF NOT EXISTS visit_labor_costs_wo_idx ON public.visit_labor_costs (work_order_id);
ALTER TABLE public.visit_labor_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.visit_labor_costs FROM anon, authenticated;
COMMENT ON TABLE public.visit_labor_costs IS
  'Crew labor cost of a visit with no job, per pay week and work day, written only by the time clock feed (syncTimeFeeds). Service role only.';

-- A row's visit must be in the row's company (the service client skips RLS; the writer loads the visit company-scoped too).
CREATE OR REPLACE FUNCTION arx_private.visit_labor_costs_same_org() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.id = NEW.work_order_id AND w.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'visit_labor_costs: work order is not in this company' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION arx_private.visit_labor_costs_same_org() FROM PUBLIC;
DROP TRIGGER IF EXISTS visit_labor_costs_same_org ON public.visit_labor_costs;
CREATE TRIGGER visit_labor_costs_same_org BEFORE INSERT OR UPDATE OF org_id, work_order_id ON public.visit_labor_costs
  FOR EACH ROW EXECUTE FUNCTION arx_private.visit_labor_costs_same_org();

-- ---- 3. Data fix: clock lines written before the daily change (reversible; NOTHING runs on its own) --------------------------
-- A pre-daily line holds a whole pay week on its week-ending day. Re-dating needs the pay rates (resolved in the app), so the
-- recompute itself is the app's own writer: scripts/clock-labor-daily-resync.ts runs syncTimeFeeds for those weeks. These
-- functions keep the before / after values so the recompute can be undone.
--   1. Look:     SELECT * FROM release_backups.clock_labor_daily('<org id>', 'preview');
--   2. Snapshot: SELECT * FROM release_backups.clock_labor_daily('<org id>', 'snapshot');      -- returns run_id
--   3. Recompute: npx tsx scripts/clock-labor-daily-resync.ts --org <org id> --apply
--   4. Record:   SELECT * FROM release_backups.clock_labor_daily('<org id>', 'record', '<run_id>');
--   5. Undo:     SELECT * FROM release_backups.undo_clock_labor_daily('<run_id>');
-- Undo puts back the before values only on lines still equal to what step 4 recorded, and archives day lines the recompute
-- created (still equal to their recorded values). A line someone's later clock edit changed is left alone and counted.
-- At ARX today: 0 clock lines. Live total 2026-12-04: one line (a demo company).

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON SCHEMA release_backups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON SCHEMA release_backups FROM authenticated; END IF;
END $$;

CREATE TABLE IF NOT EXISTS release_backups.clock_labor_daily_rows (
  run_id      uuid        NOT NULL,
  stage       text        NOT NULL CHECK (stage IN ('before', 'after')),
  line_id     uuid        NOT NULL,
  org_id      uuid        NOT NULL,
  job_id      uuid        NOT NULL,
  week_ending date        NOT NULL,
  amount      numeric     NULL,
  incurred_on date        NULL,
  description text        NULL,
  status      text        NULL,
  deleted_at  timestamptz NULL,
  approved    boolean     NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz NULL,
  PRIMARY KEY (run_id, stage, line_id)
);

-- The pre-daily lines: written by the clock, live, and still in the weekly shape.
CREATE OR REPLACE FUNCTION release_backups.clock_labor_weekly_candidates(p_org uuid)
RETURNS TABLE (line_id uuid, job_id uuid, week_ending date, amount numeric)
LANGUAGE sql STABLE AS $$
  SELECT l.id, l.job_id, l.time_week_ending, l.amount
    FROM public.job_cost_lines l
   WHERE l.org_id = p_org AND l.source = 'time_entries' AND l.time_week_ending IS NOT NULL
     AND l.deleted_at IS NULL AND l.description LIKE 'Crew time — week ending %'
$$;

CREATE OR REPLACE FUNCTION release_backups.clock_labor_daily(p_org uuid, p_mode text DEFAULT 'preview', p_run uuid DEFAULT NULL)
RETURNS TABLE (mode text, run_id uuid, job_id uuid, week_ending date, lines bigint, amount numeric)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE v_run uuid := coalesce(p_run, gen_random_uuid());
BEGIN
  IF p_mode NOT IN ('preview', 'snapshot', 'record') THEN RAISE EXCEPTION 'mode must be preview, snapshot or record'; END IF;
  IF p_mode = 'record' AND p_run IS NULL THEN RAISE EXCEPTION 'record needs the run id from snapshot'; END IF;
  IF p_mode = 'preview' THEN
    RETURN QUERY SELECT p_mode, NULL::uuid, c.job_id, c.week_ending, count(*)::bigint, sum(c.amount)
      FROM release_backups.clock_labor_weekly_candidates(p_org) c GROUP BY c.job_id, c.week_ending;
    RETURN;
  END IF;
  IF p_mode = 'snapshot' THEN
    -- Every clock line of each affected job and week (so lines the recompute changes or archives are all covered).
    INSERT INTO release_backups.clock_labor_daily_rows (run_id, stage, line_id, org_id, job_id, week_ending, amount, incurred_on, description, status, deleted_at, approved)
    SELECT v_run, 'before', l.id, l.org_id, l.job_id, l.time_week_ending, l.amount, l.incurred_on, l.description, l.status, l.deleted_at, l.approved
      FROM public.job_cost_lines l
     WHERE l.org_id = p_org AND l.source = 'time_entries'
       AND (l.job_id, l.time_week_ending) IN (SELECT c.job_id, c.week_ending FROM release_backups.clock_labor_weekly_candidates(p_org) c);
  ELSE
    -- After the recompute: every clock line of the same jobs and weeks as they are now.
    INSERT INTO release_backups.clock_labor_daily_rows (run_id, stage, line_id, org_id, job_id, week_ending, amount, incurred_on, description, status, deleted_at, approved)
    SELECT v_run, 'after', l.id, l.org_id, l.job_id, l.time_week_ending, l.amount, l.incurred_on, l.description, l.status, l.deleted_at, l.approved
      FROM public.job_cost_lines l
     WHERE l.org_id = p_org AND l.source = 'time_entries'
       AND (l.job_id, l.time_week_ending) IN (SELECT DISTINCT b.job_id, b.week_ending FROM release_backups.clock_labor_daily_rows b WHERE b.run_id = v_run AND b.stage = 'before')
    ON CONFLICT ON CONSTRAINT clock_labor_daily_rows_pkey DO UPDATE SET amount = EXCLUDED.amount, incurred_on = EXCLUDED.incurred_on, description = EXCLUDED.description,
      status = EXCLUDED.status, deleted_at = EXCLUDED.deleted_at, approved = EXCLUDED.approved, recorded_at = now();
  END IF;
  -- Report from the backup rows of this run.
  RETURN QUERY SELECT p_mode, v_run, r.job_id, r.week_ending, count(*)::bigint, sum(r.amount) FILTER (WHERE r.deleted_at IS NULL)
    FROM release_backups.clock_labor_daily_rows r
   WHERE r.run_id = v_run AND r.stage = CASE WHEN p_mode = 'snapshot' THEN 'before' ELSE 'after' END
   GROUP BY r.job_id, r.week_ending;
END;
$$;

CREATE OR REPLACE FUNCTION release_backups.undo_clock_labor_daily(p_run uuid)
RETURNS TABLE (restored bigint, archived bigint, left_alone bigint)
LANGUAGE plpgsql AS $$
DECLARE v_restored bigint; v_archived bigint; v_total bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM release_backups.clock_labor_daily_rows r WHERE r.run_id = p_run AND r.stage = 'after') THEN
    RAISE EXCEPTION 'run % has no recorded after values (run the record step first)', p_run;
  END IF;
  -- Line still exactly as recorded after the recompute?
  WITH a AS (
    SELECT r.* FROM release_backups.clock_labor_daily_rows r WHERE r.run_id = p_run AND r.stage = 'after' AND r.undone_at IS NULL
  ), unchanged AS (
    SELECT a.*, b.line_id IS NOT NULL AS existed, b.amount AS b_amount, b.incurred_on AS b_incurred_on, b.description AS b_description,
           b.status AS b_status, b.deleted_at AS b_deleted_at, b.approved AS b_approved
      FROM a
      JOIN public.job_cost_lines l ON l.id = a.line_id AND l.org_id = a.org_id
      LEFT JOIN release_backups.clock_labor_daily_rows b ON b.run_id = p_run AND b.stage = 'before' AND b.line_id = a.line_id
     WHERE l.amount IS NOT DISTINCT FROM a.amount AND l.incurred_on IS NOT DISTINCT FROM a.incurred_on
       AND l.description IS NOT DISTINCT FROM a.description AND l.deleted_at IS NOT DISTINCT FROM a.deleted_at
  ), back AS (
    UPDATE public.job_cost_lines l SET amount = u.b_amount, incurred_on = u.b_incurred_on, description = u.b_description,
           status = u.b_status, deleted_at = u.b_deleted_at, approved = coalesce(u.b_approved, l.approved), updated_at = now()
      FROM unchanged u WHERE u.existed AND l.id = u.line_id AND l.org_id = u.org_id
    RETURNING l.id
  ), gone AS (
    UPDATE public.job_cost_lines l SET deleted_at = now(), status = 'archived', updated_at = now()
      FROM unchanged u WHERE NOT u.existed AND u.deleted_at IS NULL AND l.id = u.line_id AND l.org_id = u.org_id
    RETURNING l.id
  ), mark AS (  -- a data-modifying CTE always runs, referenced or not
    UPDATE release_backups.clock_labor_daily_rows r SET undone_at = now()
     WHERE r.run_id = p_run AND r.undone_at IS NULL RETURNING 1
  )
  SELECT (SELECT count(*) FROM back), (SELECT count(*) FROM gone), (SELECT count(*) FROM release_backups.clock_labor_daily_rows r WHERE r.run_id = p_run AND r.stage = 'after' AND r.undone_at IS NULL)
    INTO v_restored, v_archived, v_total;
  RETURN QUERY SELECT v_restored, v_archived, greatest(v_total - v_restored - v_archived, 0);
END;
$$;

REVOKE ALL ON FUNCTION release_backups.clock_labor_weekly_candidates(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.clock_labor_daily(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_backups.undo_clock_labor_daily(uuid) FROM PUBLIC;
