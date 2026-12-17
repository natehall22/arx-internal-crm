-- SAMPLE CREW HOURS for Precision Maintenance (org 9e824301-03b7-4776-98bf-1709a505acdb), owner demo Thu 2026-12-17.
-- Owner asked: "create some sample hours for the crew too". Builds on the live sample run (precision_sample_rows,
-- 2026-12-17_precision_sample_data.sql): ONLY the sample crews (sub_contractors in that manifest, tracks_time) and ONLY
-- sample people on them (users in that manifest). Never the demo org, never ARX.
--
-- WHAT IT WRITES: public.time_entries only (kinds shift / work / break), exactly as the crew phone link would:
--   * pay weeks Thu-Wed (orgs.settings.payWeek is unset = the legacy Thursday-Wednesday week): weeks ending 12/2, 12/9,
--     12/16 and this week (Thu 12/17) up to the moment apply runs (company time zone).
--   * one day clock (kind 'shift') per person per crew day, a job/visit tap (kind 'work') per sample visit the crew had that
--     day (work_order_id = the visit, production_job_id = its job when it has one; skipped visits left out), drive gaps
--     between stops (closed_for_travel), a 30-35 min lunch (kind 'break') on days of 6 h or more.
--   * starts 7:00-7:25, 8-10 h days; short days Thu 11/26 (Thanksgiving) and Fri 12/4; Saturday shop mornings 11/28 and
--     12/12 (day clock only: no visits were scheduled those days, so nothing is tied to a job).
--   * crew lead taps for the crew (source / end_source 'lead_tap', tapped_via 'crew_link', tapped_by = the lead): a person
--     on two crews works with the crew they LEAD on days it has visits (Tyler: Wash crew), else with the other crew.
--   * today: only the in-progress visit (the crew is on it); anything after the moment apply runs is left out and the entry running at
--     that moment is left OPEN (crew shows "on the clock"). The app's forgot-to-clock-out rule (autoCloseHours 12) will
--     close and flag it if nobody ends it.
--
-- WHAT IT DOES NOT DO: no payroll periods, pay lines, payroll_rep_hours, job_cost_lines, visit_labor_costs, approvals,
--   crew links, notifications or messages. time_entries has one trigger (time_entries_same_org: a same-company CHECK, no
--   side effects). Payroll hours / labor cost are written by the APP (syncTimeFeeds) on the next tap, office edit or Time
--   page save for a week - NOT by this file. The sample people have no pay plan, so the app shows their hours as
--   "clocked, no pay rate set" and never pays or costs them.
--
-- HOW TO RUN (running the file changes NOTHING in company tables):
--   1. Run the file: creates the manifest table and functions in release_backups.
--   2. Look (read-only):         SELECT * FROM release_backups.precision_sample_hours('preview');
--   3. Apply:                    SELECT * FROM release_backups.precision_sample_hours('apply');
--        Refuses on any guard problem or when a run is already live (a second apply does nothing but raise). Records every
--        inserted row (id + the row as applied) in release_backups.precision_sample_hours_rows. Checks that no other
--        company's time_entries count moved.
--   4. Undo preview (read-only): SELECT * FROM release_backups.undo_precision_sample_hours('preview');
--   5. Undo:                     SELECT * FROM release_backups.undo_precision_sample_hours('apply');
--        Deletes only this run's rows that are still exactly as applied. Refuses (nothing deleted) when a row was edited /
--        removed in the office, has a change log, or the app already wrote payroll hours / labor cost from the clock:
--        then the full samples undo (undo_precision_samples) is the clean-up - it already deletes sample people's clock
--        rows, job_cost_lines and visit_labor_costs.

CREATE SCHEMA IF NOT EXISTS release_backups;
REVOKE ALL ON SCHEMA release_backups FROM PUBLIC;

CREATE TABLE IF NOT EXISTS release_backups.precision_sample_hours_rows (
  run_id     uuid        NOT NULL,
  row_id     uuid        NOT NULL,
  org_id     uuid        NOT NULL,
  applied    jsonb       NOT NULL,           -- the row exactly as inserted (to_jsonb)
  applied_at timestamptz NOT NULL DEFAULT now(),
  undone_at  timestamptz NULL,
  undo_note  text        NULL,
  PRIMARY KEY (run_id, row_id)
);

CREATE OR REPLACE FUNCTION release_backups.psh_org() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT '9e824301-03b7-4776-98bf-1709a505acdb'::uuid $$;
CREATE OR REPLACE FUNCTION release_backups.psh_id(p_key text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('precision-sample-hours-2026-12-17:' || p_key)::uuid $$;
-- 0..p_n-1, stable per key
CREATE OR REPLACE FUNCTION release_backups.psh_jit(p_key text, p_n int) RETURNS int LANGUAGE sql IMMUTABLE AS $$ SELECT (('x' || substr(md5(p_key), 1, 6))::bit(24)::int % p_n) $$;
CREATE OR REPLACE FUNCTION release_backups.psh_week_ending(p_day date) RETURNS date LANGUAGE sql IMMUTABLE AS $$ SELECT p_day + ((3 - extract(isodow FROM p_day)::int + 7) % 7) $$;

-- Sample visits a sample crew had on a day, in route order. Today: only the visit in progress (the crew is on it now).
CREATE OR REPLACE FUNCTION release_backups.psh_stops(p_crew uuid, p_day date, p_today date) RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(w.id ORDER BY w.stop_order NULLS LAST, w.work_order_number, w.id), ARRAY[]::uuid[])
    FROM public.work_orders w
   WHERE w.org_id = release_backups.psh_org() AND w.assigned_sub_id = p_crew AND w.scheduled_date = p_day
     AND w.status::text <> 'skipped' AND w.skipped_at IS NULL
     AND (p_day < p_today OR w.status::text = 'in_progress')
     AND EXISTS (SELECT 1 FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL AND m.tbl = 'work_orders' AND m.row_id = w.id)
$$;

-- The rows a run would insert at instant p_now. Pure read: preview and apply both use it.
CREATE OR REPLACE FUNCTION release_backups.psh_rows(p_now timestamptz) RETURNS SETOF public.time_entries LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_org uuid := release_backups.psh_org();
  v_tz text;
  v_today date;
  v_last date;
  v_shop_crew uuid;
  d date;
  c record;
  p record;
  v_stops uuid[];
  v_shop boolean;
  v_key text;
  v_start timestamptz;
  v_len interval;
  v_dur interval;
  v_lunch timestamptz;
  v_lunch_len interval;
  i int;
  k int;
  s timestamptz;
  e timestamptz;
  r public.time_entries;
BEGIN
  SELECT o.timezone INTO v_tz FROM public.orgs o WHERE o.id = v_org;
  v_today := (p_now AT TIME ZONE v_tz)::date;
  v_last := least(v_today, DATE '2026-12-17');
  -- Saturday shop mornings go to the sample crew with the most active sample people.
  SELECT s2.id INTO v_shop_crew FROM public.sub_contractors s2
   WHERE s2.org_id = v_org AND s2.tracks_time AND s2.active
     AND EXISTS (SELECT 1 FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL AND m.tbl = 'sub_contractors' AND m.row_id = s2.id)
   ORDER BY (SELECT count(*) FROM public.crew_members cm JOIN public.users u ON u.id = cm.user_id AND u.active AND u.org_id = v_org WHERE cm.sub_id = s2.id) DESC, s2.id LIMIT 1;

  FOR d IN SELECT g::date FROM generate_series(DATE '2026-11-26', v_last, interval '1 day') g LOOP
    CONTINUE WHEN extract(isodow FROM d) = 7;
    FOR c IN
      SELECT s2.id,
             (SELECT cm.user_id FROM public.crew_members cm JOIN public.users u ON u.id = cm.user_id AND u.active AND u.org_id = v_org
               WHERE cm.sub_id = s2.id AND cm.is_lead ORDER BY cm.user_id LIMIT 1) AS lead
        FROM public.sub_contractors s2
       WHERE s2.org_id = v_org AND s2.tracks_time AND s2.active
         AND EXISTS (SELECT 1 FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL AND m.tbl = 'sub_contractors' AND m.row_id = s2.id)
       ORDER BY s2.id
    LOOP
      CONTINUE WHEN c.lead IS NULL;
      v_stops := release_backups.psh_stops(c.id, d, v_today);
      v_shop := extract(isodow FROM d) = 6 AND d IN (DATE '2026-11-28', DATE '2026-12-12') AND c.id = v_shop_crew;
      CONTINUE WHEN cardinality(v_stops) = 0 AND NOT v_shop;
      CONTINUE WHEN extract(isodow FROM d) = 6 AND NOT v_shop;

      v_key := c.id::text || ':' || d::text;
      v_start := ((d::text || ' 07:00')::timestamp + make_interval(mins => release_backups.psh_jit(v_key || ':start', 26))) AT TIME ZONE v_tz;
      v_len := CASE
        WHEN v_shop THEN interval '4 hours 30 minutes' + make_interval(mins => release_backups.psh_jit(v_key || ':len', 31))
        WHEN d IN (DATE '2026-11-26', DATE '2026-12-04') THEN interval '5 hours' + make_interval(mins => release_backups.psh_jit(v_key || ':len', 31))
        ELSE interval '8 hours' + make_interval(mins => 15 * release_backups.psh_jit(v_key || ':len', 9)) END;
      v_lunch := NULL;
      IF v_len >= interval '6 hours' THEN
        v_lunch := v_start + interval '4 hours 30 minutes' + make_interval(mins => release_backups.psh_jit(v_key || ':lunch', 31));
        v_lunch_len := interval '30 minutes' + make_interval(mins => release_backups.psh_jit(v_key || ':lunchlen', 6));
      END IF;
      IF cardinality(v_stops) > 0 THEN
        -- 15 min load-out, 20 min drive between stops, 20 min back at the end
        v_dur := (v_len - interval '35 minutes' - (cardinality(v_stops) - 1) * interval '20 minutes') / cardinality(v_stops);
      END IF;

      FOR p IN
        SELECT cm.user_id FROM public.crew_members cm JOIN public.users u ON u.id = cm.user_id AND u.active AND u.org_id = v_org
         WHERE cm.sub_id = c.id
           AND EXISTS (SELECT 1 FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL AND m.tbl = 'users' AND m.row_id = cm.user_id)
           -- a person who LEADS another sample crew with visits today works with that crew
           AND NOT EXISTS (SELECT 1 FROM public.crew_members c2 WHERE c2.user_id = cm.user_id AND c2.is_lead AND c2.sub_id <> c.id
                             AND EXISTS (SELECT 1 FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL AND m.tbl = 'sub_contractors' AND m.row_id = c2.sub_id)
                             AND cardinality(release_backups.psh_stops(c2.sub_id, d, v_today)) > 0)
         ORDER BY cm.user_id
      LOOP
        -- day clock, then each stop, then lunch
        FOR i IN 0 .. cardinality(v_stops) + 1 LOOP
          r := NULL;
          r.org_id := v_org; r.user_id := p.user_id; r.sub_id := c.id;
          r.source := 'lead_tap'; r.end_source := 'lead_tap'; r.tapped_via := 'crew_link';
          r.tapped_by_user_id := c.lead; r.ended_by_user_id := c.lead;
          r.closed_for_travel := false; r.needs_review := false;
          IF i = 0 THEN
            r.kind := 'shift'; s := v_start; e := v_start + v_len;
            r.id := release_backups.psh_id(p.user_id::text || ':' || d::text || ':shift');
          ELSIF i <= cardinality(v_stops) THEN
            r.kind := 'work';
            s := v_start + interval '15 minutes' + (i - 1) * (v_dur + interval '20 minutes');
            e := s + v_dur;
            r.work_order_id := v_stops[i];
            SELECT w.job_id INTO r.production_job_id FROM public.work_orders w WHERE w.id = v_stops[i];
            r.closed_for_travel := i < cardinality(v_stops);
            r.id := release_backups.psh_id(p.user_id::text || ':' || d::text || ':work:' || v_stops[i]::text);
          ELSE
            CONTINUE WHEN v_lunch IS NULL;
            r.kind := 'break'; s := v_lunch; e := v_lunch + v_lunch_len;
            -- like the app's break_start: the break carries the stop open at that moment (none in a drive gap)
            FOR k IN 1 .. cardinality(v_stops) LOOP
              IF v_lunch >= v_start + interval '15 minutes' + (k - 1) * (v_dur + interval '20 minutes')
                 AND v_lunch < v_start + interval '15 minutes' + (k - 1) * (v_dur + interval '20 minutes') + v_dur THEN
                r.work_order_id := v_stops[k];
                SELECT w.job_id INTO r.production_job_id FROM public.work_orders w WHERE w.id = v_stops[k];
              END IF;
            END LOOP;
            r.id := release_backups.psh_id(p.user_id::text || ':' || d::text || ':break');
          END IF;
          r.started_at := date_trunc('minute', s);
          r.ended_at := date_trunc('minute', e);
          CONTINUE WHEN r.started_at >= p_now;
          IF r.ended_at > p_now THEN   -- running right now: left open, as the crew page would show it
            r.ended_at := NULL; r.end_source := NULL; r.ended_by_user_id := NULL; r.closed_for_travel := false;
          END IF;
          r.ended_recorded_at := r.ended_at;
          r.created_at := r.started_at;
          r.updated_at := coalesce(r.ended_at, r.started_at);
          RETURN NEXT r;
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION release_backups.psh_guard() RETURNS TABLE (problem text) LANGUAGE plpgsql STABLE AS $$
DECLARE v_org uuid := release_backups.psh_org(); v_n bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = v_org AND o.name = 'Precision Maintenance' AND o.is_demo IS NOT TRUE AND o.original_brand IS NOT TRUE) THEN
    problem := 'company is not the real Precision Maintenance org (or is flagged demo / original brand)'; RETURN NEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = v_org AND o.timezone = 'America/New_York') THEN
    problem := 'company time zone is not America/New_York (days were picked for it)'; RETURN NEXT;
  END IF;
  IF EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = v_org AND o.settings ? 'payWeek') THEN
    problem := 'company now has its own pay week (orgs.settings.payWeek): the Thu-Wed weeks this file was written for may not match - re-check'; RETURN NEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL AND m.tbl = 'sub_contractors') THEN
    problem := 'no live sample run (sample crews) - apply precision_samples first'; RETURN NEXT;
  END IF;
  SELECT count(*) INTO v_n FROM public.sub_contractors s
   WHERE s.id IN (SELECT m.row_id FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL AND m.tbl = 'sub_contractors')
     AND s.org_id = v_org AND s.tracks_time AND s.active
     AND NOT EXISTS (SELECT 1 FROM public.crew_members cm JOIN public.users u ON u.id = cm.user_id AND u.active AND u.org_id = v_org WHERE cm.sub_id = s.id AND cm.is_lead);
  IF v_n > 0 THEN problem := format('%s sample crew(s) have no active lead (crew-lead-only clock)', v_n); RETURN NEXT; END IF;
  IF EXISTS (SELECT 1 FROM release_backups.precision_sample_hours_rows h WHERE h.undone_at IS NULL) THEN
    problem := 'a sample-hours run is already live (undo it first)'; RETURN NEXT;
  END IF;
  SELECT count(*) INTO v_n FROM public.time_entries t WHERE t.org_id = v_org
     AND t.user_id IN (SELECT m.row_id FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL AND m.tbl = 'users');
  IF v_n > 0 THEN problem := format('sample people already have %s clock row(s) (taps since the samples went in?) - look before adding more', v_n); RETURN NEXT; END IF;
  IF EXISTS (SELECT 1 FROM public.time_entries t WHERE t.id IN (SELECT x.id FROM release_backups.psh_rows(now()) x)) THEN
    problem := 'sample-hours ids already exist without a live run'; RETURN NEXT;
  END IF;
  SELECT count(*) INTO v_n FROM public.payroll_periods pp WHERE pp.org_id = v_org AND pp.status::text <> 'open'
     AND pp.cutoff_at > TIMESTAMPTZ '2026-11-26 00:00 America/New_York' AND pp.cutoff_at < TIMESTAMPTZ '2026-12-25 00:00 America/New_York';
  IF v_n > 0 THEN problem := format('%s pay week(s) in the range are no longer open (approved / being approved)', v_n); RETURN NEXT; END IF;
END $$;

-- preview | apply
CREATE OR REPLACE FUNCTION release_backups.precision_sample_hours(p_mode text DEFAULT 'preview')
RETURNS TABLE (section text, item text, n bigint, detail text) LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid := release_backups.psh_org();
  v_tz text;
  v_now timestamptz := now();
  v_run uuid := gen_random_uuid();
  v_problems text[];
  v_other_before bigint;
  v_other_after bigint;
  v_made bigint;
  rec record;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  SELECT o.timezone INTO v_tz FROM public.orgs o WHERE o.id = v_org;
  SELECT array_agg(g.problem) INTO v_problems FROM release_backups.psh_guard() g;
  FOR rec IN SELECT unnest(coalesce(v_problems, ARRAY[]::text[])) AS p LOOP
    section := 'GUARD FAILED'; item := rec.p; n := NULL; detail := NULL; RETURN NEXT;
  END LOOP;
  SELECT count(*) INTO v_other_before FROM public.time_entries t WHERE t.org_id <> v_org;

  IF p_mode = 'preview' THEN
    section := 'guard'; item := CASE WHEN v_problems IS NULL THEN 'all checks pass' ELSE 'apply is refused until these are fixed' END;
    n := coalesce(array_length(v_problems, 1), 0); detail := NULL; RETURN NEXT;
    FOR rec IN SELECT x.kind, count(*) AS c, count(*) FILTER (WHERE x.ended_at IS NULL) AS open FROM release_backups.psh_rows(v_now) x GROUP BY 1 ORDER BY 1 LOOP
      section := 'would insert time_entries'; item := rec.kind; n := rec.c; detail := CASE WHEN rec.open > 0 THEN rec.open || ' left open (running now)' END; RETURN NEXT;
    END LOOP;
    FOR rec IN
      SELECT release_backups.psh_week_ending((x.started_at AT TIME ZONE v_tz)::date) AS wk, u.full_name AS who, s.company_name AS crew,
             count(DISTINCT (x.started_at AT TIME ZONE v_tz)::date) FILTER (WHERE x.kind = 'shift') AS days,
             round(sum(extract(epoch FROM (x.ended_at - x.started_at))) FILTER (WHERE x.kind = 'shift') / 3600.0
                 - coalesce(sum(extract(epoch FROM (x.ended_at - x.started_at))) FILTER (WHERE x.kind = 'break'), 0) / 3600.0, 2) AS paid_h,
             count(*) FILTER (WHERE x.kind = 'work') AS stops
        FROM release_backups.psh_rows(v_now) x JOIN public.users u ON u.id = x.user_id JOIN public.sub_contractors s ON s.id = x.sub_id
       GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
    LOOP
      section := 'week ending ' || rec.wk; item := rec.who || ' (' || rec.crew || ')'; n := rec.days;
      detail := format('%s day(s), %s h closed day-clock time less lunch, %s visit tap(s)', rec.days, coalesce(rec.paid_h::text, 'still running:'), rec.stops); RETURN NEXT;
    END LOOP;
    section := 'unchanged elsewhere'; item := 'time_entries in every other company'; n := v_other_before; detail := 'apply re-checks this count'; RETURN NEXT;
    RETURN;
  END IF;

  IF v_problems IS NOT NULL THEN RAISE EXCEPTION 'refused: % guard problem(s): %', array_length(v_problems, 1), array_to_string(v_problems, ' | '); END IF;
  IF EXISTS (SELECT 1 FROM release_backups.psh_rows(v_now) x WHERE x.org_id IS DISTINCT FROM v_org) THEN RAISE EXCEPTION 'refused: a built row is not in Precision Maintenance'; END IF;

  WITH ins AS (INSERT INTO public.time_entries SELECT * FROM release_backups.psh_rows(v_now) RETURNING *)
  INSERT INTO release_backups.precision_sample_hours_rows (run_id, row_id, org_id, applied)
  SELECT v_run, ins.id, ins.org_id, to_jsonb(ins) FROM ins;
  GET DIAGNOSTICS v_made = ROW_COUNT;

  SELECT count(*) INTO v_other_after FROM public.time_entries t WHERE t.org_id <> v_org;
  IF v_other_after <> v_other_before THEN RAISE EXCEPTION 'refused: another company''s time_entries count moved (% -> %); rolled back', v_other_before, v_other_after; END IF;

  FOR rec IN SELECT t.kind, count(*) AS c FROM public.time_entries t JOIN release_backups.precision_sample_hours_rows h ON h.run_id = v_run AND h.row_id = t.id GROUP BY 1 ORDER BY 1 LOOP
    section := 'inserted time_entries'; item := rec.kind; n := rec.c; detail := v_run::text; RETURN NEXT;
  END LOOP;
  section := 'unchanged elsewhere'; item := 'time_entries in every other company'; n := v_other_after; detail := 'same as before apply'; RETURN NEXT;
END $$;

-- preview | apply
CREATE OR REPLACE FUNCTION release_backups.undo_precision_sample_hours(p_mode text DEFAULT 'preview')
RETURNS TABLE (section text, item text, n bigint, detail text) LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid := release_backups.psh_org();
  v_run uuid;
  v_blockers bigint := 0;
  v_cnt bigint;
  rec record;
BEGIN
  IF p_mode NOT IN ('preview', 'apply') THEN RAISE EXCEPTION 'mode must be preview or apply'; END IF;
  SELECT h.run_id INTO v_run FROM release_backups.precision_sample_hours_rows h WHERE h.undone_at IS NULL LIMIT 1;
  IF v_run IS NULL THEN section := 'nothing to undo'; item := 'no live sample-hours run'; n := 0; detail := NULL; RETURN NEXT; RETURN; END IF;

  CREATE TEMP TABLE IF NOT EXISTS psh_undo_state (row_id uuid PRIMARY KEY, state text) ON COMMIT DROP;
  TRUNCATE psh_undo_state;
  INSERT INTO psh_undo_state
  SELECT h.row_id,
         CASE WHEN t.id IS NULL THEN 'already gone'
              WHEN EXISTS (SELECT 1 FROM public.time_entry_changes c WHERE c.time_entry_id = h.row_id) THEN 'BLOCKER: has an office change log'
              WHEN to_jsonb(t) <> h.applied THEN 'BLOCKER: changed since apply (edited, removed, closed by the app ...)'
              ELSE 'unchanged: will delete' END
    FROM release_backups.precision_sample_hours_rows h LEFT JOIN public.time_entries t ON t.id = h.row_id
   WHERE h.run_id = v_run AND h.undone_at IS NULL;
  FOR rec IN SELECT s.state, count(*) AS c FROM psh_undo_state s GROUP BY 1 ORDER BY 1 LOOP
    section := 'rows'; item := rec.state; n := rec.c; detail := v_run::text; RETURN NEXT;
    IF rec.state LIKE 'BLOCKER%' THEN v_blockers := v_blockers + rec.c; END IF;
  END LOOP;

  -- Rows the APP derived from the clock after apply (sync on a tap / office edit / Time page save). Not removed here.
  SELECT count(*) INTO v_cnt FROM public.payroll_rep_hours ph WHERE ph.org_id = v_org AND ph.hours_source = 'clock'
     AND ph.user_id IN (SELECT m.row_id FROM release_backups.precision_sample_rows m WHERE m.undone_at IS NULL AND m.tbl = 'users');
  IF v_cnt > 0 THEN section := 'derived by the app'; item := 'payroll_rep_hours (clock) for sample people'; n := v_cnt; detail := 'BLOCKER: payroll hours were fed from these clock rows'; RETURN NEXT; v_blockers := v_blockers + v_cnt; END IF;
  SELECT count(*) INTO v_cnt FROM public.job_cost_lines jl WHERE jl.org_id = v_org AND jl.source = 'time_entries' AND jl.deleted_at IS NULL
     AND jl.job_id IN (SELECT t.production_job_id FROM public.time_entries t JOIN release_backups.precision_sample_hours_rows h ON h.run_id = v_run AND h.row_id = t.id);
  IF v_cnt > 0 THEN section := 'derived by the app'; item := 'job_cost_lines (clock) on jobs these rows touch'; n := v_cnt; detail := 'BLOCKER: labor cost was fed from these clock rows'; RETURN NEXT; v_blockers := v_blockers + v_cnt; END IF;
  SELECT count(*) INTO v_cnt FROM public.visit_labor_costs vl WHERE vl.org_id = v_org
     AND vl.work_order_id IN (SELECT t.work_order_id FROM public.time_entries t JOIN release_backups.precision_sample_hours_rows h ON h.run_id = v_run AND h.row_id = t.id);
  IF v_cnt > 0 THEN section := 'derived by the app'; item := 'visit_labor_costs on visits these rows touch'; n := v_cnt; detail := 'BLOCKER: labor cost was fed from these clock rows'; RETURN NEXT; v_blockers := v_blockers + v_cnt; END IF;

  IF v_blockers > 0 THEN
    section := 'note'; item := 'undo is refused while blockers exist; the full samples undo (undo_precision_samples) removes sample people''s clock rows and the clock labor lines';
    n := v_blockers; detail := NULL; RETURN NEXT;
  END IF;
  IF p_mode = 'preview' THEN RETURN; END IF;
  IF v_blockers > 0 THEN RAISE EXCEPTION 'refused: % blocker(s) (run undo preview); nothing was deleted', v_blockers; END IF;

  DELETE FROM public.time_entries t USING psh_undo_state s
   WHERE t.id = s.row_id AND s.state = 'unchanged: will delete' AND t.org_id = v_org;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  UPDATE release_backups.precision_sample_hours_rows h SET undone_at = now(), undo_note = s.state
    FROM psh_undo_state s WHERE h.run_id = v_run AND h.row_id = s.row_id;
  section := 'deleted time_entries'; item := 'this run''s unchanged rows'; n := v_cnt; detail := v_run::text; RETURN NEXT;
END $$;

