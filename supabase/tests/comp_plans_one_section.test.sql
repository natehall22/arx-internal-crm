-- Minimal schema + migration 202612070040, then assertions. Run by run-comp-plans-one-section.sh (drops schema public).
DROP SCHEMA IF EXISTS arx_private CASCADE;
DROP SCHEMA public CASCADE; CREATE SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE orgs (id uuid PRIMARY KEY, timezone text, settings jsonb, original_brand boolean DEFAULT false);
CREATE TABLE users (id uuid PRIMARY KEY, org_id uuid, role text, active boolean DEFAULT true, UNIQUE (org_id, id));
CREATE TABLE comp_plans (id uuid PRIMARY KEY, org_id uuid, plan_purpose text DEFAULT 'primary', is_active boolean DEFAULT true,
  applicable_roles text[], UNIQUE (org_id, id));
CREATE TABLE user_comp_plans (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, user_id uuid, comp_plan_id uuid,
  replaced_assignment_id uuid, effective_from date, effective_to date, override_percentage numeric, created_by_user_id uuid,
  change_reason text,
  CONSTRAINT user_comp_plans_no_overlap EXCLUDE USING gist (org_id WITH =, user_id WITH =, daterange(effective_from, effective_to, '[]') WITH &&));
CREATE TABLE primary_comp_plan_assignment_cancellations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid,
  assignment_id uuid, assignment_snapshot jsonb, cancelled_at timestamptz DEFAULT now(), cancelled_by_user_id uuid, cancellation_reason text);
CREATE TABLE user_manager_assignments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, user_id uuid, manager_user_id uuid,
  effective_from date, effective_to date);
CREATE TABLE management_comp_overlay_plan_versions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, comp_plan_id uuid,
  lane text, override_percent numeric(5,2), effective_from date, created_at timestamptz DEFAULT now(), created_by_user_id uuid,
  change_reason text, UNIQUE (org_id, comp_plan_id, lane, effective_from));
CREATE TABLE user_management_comp_overlay_assignments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, user_id uuid,
  comp_plan_id uuid, replaced_assignment_id uuid, lane text, effective_from date, effective_to date, created_at timestamptz DEFAULT now(),
  created_by_user_id uuid, change_reason text, ended_at timestamptz, ended_by_user_id uuid, end_reason text, cancelled_at timestamptz,
  cancelled_by_user_id uuid, cancellation_reason text,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  EXCLUDE USING gist (org_id WITH =, user_id WITH =, lane WITH =, daterange(effective_from, effective_to, '[]') WITH &&) WHERE (cancelled_at IS NULL));

INSERT INTO orgs (id, timezone, settings, original_brand) VALUES
 ('55555555-5555-4555-8555-555555555555', 'America/New_York', '{"payWeek": {"weekStartDay": 1}}', true),
 ('66666666-6666-4666-8666-666666666666', 'America/New_York', NULL, false),
 ('77777777-7777-4777-8777-777777777777', 'America/New_York', '{"compPlanRoles": {"roles": []}}', true);
\i supabase/migrations/202612070040_comp_plans_one_section.sql
-- Idempotent: applying twice is safe.
\i supabase/migrations/202612070040_comp_plans_one_section.sql
CREATE TRIGGER trg_protect_management_overlay_assignment_history
BEFORE UPDATE OR DELETE ON user_management_comp_overlay_assignments
FOR EACH ROW EXECUTE FUNCTION protect_management_overlay_assignment_history();

INSERT INTO orgs VALUES
 ('11111111-1111-4111-8111-111111111111', 'America/New_York'),
 ('22222222-2222-4222-8222-222222222222', 'America/Los_Angeles'),
 ('33333333-3333-4333-8333-333333333333', 'Not/AZone'),
 ('44444444-4444-4444-8444-444444444444', NULL);

-- 7. The original company's role names became its own setting; nothing else touched, an existing value kept.
DO $$
DECLARE v jsonb;
BEGIN
  SELECT settings INTO v FROM orgs WHERE id = '55555555-5555-4555-8555-555555555555';
  IF v->'payWeek' IS DISTINCT FROM '{"weekStartDay": 1}'::jsonb THEN RAISE EXCEPTION 'other settings must be kept'; END IF;
  IF jsonb_array_length(v->'compPlanRoles'->'roles') <> 11 OR v->'compPlanRoles'->'roles'->0->>'label' <> 'Field Marketer'
     OR v->'compPlanRoles'->'newPlanRoles' <> '["sales_rep"]'::jsonb THEN RAISE EXCEPTION 'original company role names must be filled'; END IF;
  IF (SELECT settings FROM orgs WHERE id = '66666666-6666-4666-8666-666666666666') IS NOT NULL THEN RAISE EXCEPTION 'other companies untouched'; END IF;
  IF (SELECT settings FROM orgs WHERE id = '77777777-7777-4777-8777-777777777777') <> '{"compPlanRoles": {"roles": []}}'::jsonb THEN RAISE EXCEPTION 'an existing value is never overwritten'; END IF;
END $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Company "today", across both clock changes (March 8 and November 1, 2026)
DO $$
DECLARE ny uuid := '11111111-1111-4111-8111-111111111111'; la uuid := '22222222-2222-4222-8222-222222222222';
  bad uuid := '33333333-3333-4333-8333-333333333333'; blank uuid := '44444444-4444-4444-8444-444444444444';
BEGIN
  -- March: EST (UTC-5) before 2 AM March 8, EDT (UTC-4) after.
  IF arx_private.org_today(ny, '2026-03-08 04:59:00+00') <> '2026-03-07' THEN RAISE EXCEPTION 'March: 11:59 PM EST is still March 7'; END IF;
  IF arx_private.org_today(ny, '2026-03-08 05:00:00+00') <> '2026-03-08' THEN RAISE EXCEPTION 'March: midnight EST is March 8'; END IF;
  IF arx_private.org_today(ny, '2026-03-09 03:59:00+00') <> '2026-03-08' THEN RAISE EXCEPTION 'March: 11:59 PM EDT is still March 8'; END IF;
  IF arx_private.org_today(ny, '2026-03-09 04:00:00+00') <> '2026-03-09' THEN RAISE EXCEPTION 'March: midnight EDT is March 9'; END IF;
  IF arx_private.org_today(la, '2026-03-09 06:59:00+00') <> '2026-03-08' THEN RAISE EXCEPTION 'March LA: 11:59 PM PDT is March 8'; END IF;
  IF arx_private.org_today(la, '2026-03-09 07:00:00+00') <> '2026-03-09' THEN RAISE EXCEPTION 'March LA: midnight PDT is March 9'; END IF;
  -- November: EDT before 2 AM November 1, EST after.
  IF arx_private.org_today(ny, '2026-11-01 03:59:00+00') <> '2026-10-31' THEN RAISE EXCEPTION 'Nov: 11:59 PM EDT is still Oct 31'; END IF;
  IF arx_private.org_today(ny, '2026-11-01 04:00:00+00') <> '2026-11-01' THEN RAISE EXCEPTION 'Nov: midnight EDT is Nov 1'; END IF;
  IF arx_private.org_today(ny, '2026-11-02 04:59:00+00') <> '2026-11-01' THEN RAISE EXCEPTION 'Nov: 11:59 PM EST is still Nov 1'; END IF;
  IF arx_private.org_today(ny, '2026-11-02 05:00:00+00') <> '2026-11-02' THEN RAISE EXCEPTION 'Nov: midnight EST is Nov 2'; END IF;
  IF arx_private.org_today(la, '2026-11-02 05:30:00+00') <> '2026-11-01' THEN RAISE EXCEPTION 'Nov LA: 9:30 PM PST is Nov 1, not Eastern Nov 2'; END IF;
  -- A bad or missing zone falls back to the app default (Eastern), never errors.
  IF arx_private.org_today(bad, '2026-11-02 04:59:00+00') <> '2026-11-01' THEN RAISE EXCEPTION 'bad zone must fall back to Eastern'; END IF;
  IF arx_private.org_today(blank, '2026-03-09 04:00:00+00') <> '2026-03-09' THEN RAISE EXCEPTION 'missing zone must fall back to Eastern'; END IF;
  IF arx_private.org_today(gen_random_uuid(), '2026-03-09 04:00:00+00') <> '2026-03-09' THEN RAISE EXCEPTION 'unknown org must fall back to Eastern'; END IF;
END $$;

-- ---------------------------------------------------------------------------------------------------------------------
INSERT INTO users VALUES
 ('00000000-0000-4000-8000-0000000000a1','11111111-1111-4111-8111-111111111111','admin',true),
 ('00000000-0000-4000-8000-0000000000a2','11111111-1111-4111-8111-111111111111','sales_rep',true),
 ('00000000-0000-4000-8000-0000000000a3','11111111-1111-4111-8111-111111111111','sales_rep',true),
 ('00000000-0000-4000-8000-0000000000a4','11111111-1111-4111-8111-111111111111','sales_rep',true),
 ('00000000-0000-4000-8000-0000000000c1','22222222-2222-4222-8222-222222222222','admin',true),
 ('00000000-0000-4000-8000-0000000000c2','22222222-2222-4222-8222-222222222222','sales_rep',true);
INSERT INTO comp_plans (id, org_id, plan_purpose, is_active) VALUES
 ('00000000-0000-4000-8000-0000000000b1','11111111-1111-4111-8111-111111111111','primary',true),
 ('00000000-0000-4000-8000-0000000000b2','11111111-1111-4111-8111-111111111111','primary',true),
 ('00000000-0000-4000-8000-0000000000b3','11111111-1111-4111-8111-111111111111','management_overlay',true),
 ('00000000-0000-4000-8000-0000000000b4','11111111-1111-4111-8111-111111111111','primary',false),
 ('00000000-0000-4000-8000-0000000000d1','22222222-2222-4222-8222-222222222222','primary',true);

-- 2 + 6. Primary: start today, same-day refusal, audited end, cancel restores
DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  rep uuid := '00000000-0000-4000-8000-0000000000a2'; p1 uuid := '00000000-0000-4000-8000-0000000000b1';
  p2 uuid := '00000000-0000-4000-8000-0000000000b2'; p_off uuid := '00000000-0000-4000-8000-0000000000b4';
  t date := arx_private.org_today('11111111-1111-4111-8111-111111111111'); first_id uuid; second_id uuid; sched uuid; r record;
BEGIN
  INSERT INTO user_comp_plans (org_id, user_id, comp_plan_id, effective_from, created_by_user_id, change_reason)
  VALUES (o, rep, p1, t - 30, admin, 'seed') RETURNING id INTO first_id;

  BEGIN PERFORM assign_primary_comp_plan(o, rep, p2, t - 1, NULL, admin, 'x'); RAISE EXCEPTION 'past start must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'past start%' THEN RAISE; END IF; END;
  BEGIN PERFORM assign_primary_comp_plan(o, rep, p_off, t, NULL, admin, 'x'); RAISE EXCEPTION 'inactive plan must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'inactive plan%' THEN RAISE; END IF; END;

  second_id := assign_primary_comp_plan(o, rep, p2, t, NULL, admin, 'moved today');
  SELECT * INTO r FROM user_comp_plans WHERE id = first_id;
  IF r.effective_to <> t - 1 OR r.ended_by_user_id <> admin OR r.end_reason <> 'Replaced: moved today' OR r.ended_at IS NULL THEN
    RAISE EXCEPTION 'previous plan must end yesterday with who and why';
  END IF;
  BEGIN PERFORM assign_primary_comp_plan(o, rep, p1, t, NULL, admin, 'again'); RAISE EXCEPTION 'second change today must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'second change%' THEN RAISE; END IF; END;

  -- Scheduled tomorrow, then cancelled: today's row reopens with its end audit cleared.
  sched := assign_primary_comp_plan(o, rep, p1, t + 1, NULL, admin, 'tomorrow');
  IF (SELECT effective_to FROM user_comp_plans WHERE id = second_id) <> t THEN RAISE EXCEPTION 'today row must end today when tomorrow is scheduled'; END IF;
  PERFORM cancel_scheduled_primary_comp_plan(o, sched, admin, 'changed my mind');
  SELECT * INTO r FROM user_comp_plans WHERE id = second_id;
  IF r.effective_to IS NOT NULL OR r.ended_at IS NOT NULL OR r.end_reason IS NOT NULL THEN RAISE EXCEPTION 'cancel must reopen the predecessor cleanly'; END IF;
  IF (SELECT count(*) FROM primary_comp_plan_assignment_cancellations) <> 1 THEN RAISE EXCEPTION 'cancellation must be recorded'; END IF;

  -- End: needs a reason, not in the past, records who and why.
  BEGIN PERFORM end_primary_comp_plan(o, second_id, t, admin, ' '); RAISE EXCEPTION 'blank reason must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'blank reason%' THEN RAISE; END IF; END;
  BEGIN PERFORM end_primary_comp_plan(o, second_id, t - 1, admin, 'x'); RAISE EXCEPTION 'past end must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'past end%' THEN RAISE; END IF; END;
  BEGIN PERFORM end_primary_comp_plan('22222222-2222-4222-8222-222222222222', second_id, t, '00000000-0000-4000-8000-0000000000c1', 'x');
    RAISE EXCEPTION 'another company must not end it';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'another company%' THEN RAISE; END IF; END;
  PERFORM end_primary_comp_plan(o, second_id, t, admin, 'left the company');
  SELECT * INTO r FROM user_comp_plans WHERE id = second_id;
  IF r.effective_to <> t OR r.end_reason <> 'left the company' OR r.ended_by_user_id <> admin THEN RAISE EXCEPTION 'end must be audited'; END IF;
  BEGIN PERFORM end_primary_comp_plan(o, second_id, t, admin, 'again'); RAISE EXCEPTION 'ending twice must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'ending twice%' THEN RAISE; END IF; END;

  -- A scheduled plan is cancelled, never ended.
  sched := assign_primary_comp_plan(o, rep, p1, t + 3, NULL, admin, 'later');
  BEGIN PERFORM end_primary_comp_plan(o, sched, t + 5, admin, 'x'); RAISE EXCEPTION 'scheduled plan must not be ended';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'scheduled plan%' THEN RAISE; END IF; END;
END $$;

-- The LA company's "today" is its own: a start on its own today is accepted.
DO $$
BEGIN
  PERFORM assign_primary_comp_plan('22222222-2222-4222-8222-222222222222', '00000000-0000-4000-8000-0000000000c2',
    '00000000-0000-4000-8000-0000000000d1', arx_private.org_today('22222222-2222-4222-8222-222222222222'), NULL,
    '00000000-0000-4000-8000-0000000000c1', 'LA today');
END $$;

-- 3 + 4. Team override on a PRIMARY plan, starting today, replacing yesterday; trigger still guards direct writes
DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  mgr uuid := '00000000-0000-4000-8000-0000000000a3'; rep uuid := '00000000-0000-4000-8000-0000000000a4';
  p_primary uuid := '00000000-0000-4000-8000-0000000000b2'; p_overlay uuid := '00000000-0000-4000-8000-0000000000b3';
  p_off uuid := '00000000-0000-4000-8000-0000000000b4';
  t date := arx_private.org_today('11111111-1111-4111-8111-111111111111'); old_id uuid; new_id uuid; r record;
BEGIN
  BEGIN PERFORM assign_management_comp_overlay(o, mgr, p_primary, 'closer', 1, t, admin, 'x'); RAISE EXCEPTION 'no reports must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'no reports%' THEN RAISE; END IF; END;
  INSERT INTO user_manager_assignments (org_id, user_id, manager_user_id, effective_from) VALUES (o, rep, mgr, t - 60);

  INSERT INTO user_management_comp_overlay_assignments (org_id, user_id, comp_plan_id, lane, effective_from, created_by_user_id, change_reason)
  VALUES (o, mgr, p_overlay, 'closer', t - 20, admin, 'seed') RETURNING id INTO old_id;

  BEGIN PERFORM assign_management_comp_overlay(o, mgr, p_off, 'closer', 1, t, admin, 'x'); RAISE EXCEPTION 'inactive plan must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'inactive plan%' THEN RAISE; END IF; END;
  BEGIN PERFORM assign_management_comp_overlay(o, mgr, p_primary, 'closer', 1, t - 1, admin, 'x'); RAISE EXCEPTION 'past start must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'past start%' THEN RAISE; END IF; END;

  -- The trigger still refuses a hand-written end before today.
  BEGIN
    UPDATE user_management_comp_overlay_assignments SET effective_to = t - 1, ended_at = now(), ended_by_user_id = admin, end_reason = 'oops'
    WHERE id = old_id;
    RAISE EXCEPTION 'direct end yesterday must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'direct end%' THEN RAISE; END IF; END;

  new_id := assign_management_comp_overlay(o, mgr, p_primary, 'closer', 1.5, t, admin, 'one plan, both parts');
  SELECT * INTO r FROM user_management_comp_overlay_assignments WHERE id = old_id;
  IF r.effective_to <> t - 1 OR r.ended_at IS NULL THEN RAISE EXCEPTION 'old overlay must end yesterday'; END IF;
  IF (SELECT override_percent FROM management_comp_overlay_plan_versions WHERE comp_plan_id = p_primary AND lane = 'closer' AND effective_from = t) <> 1.5 THEN
    RAISE EXCEPTION 'the primary plan must carry a team override version';
  END IF;
  BEGIN PERFORM assign_management_comp_overlay(o, mgr, p_overlay, 'closer', 1, t, admin, 'again'); RAISE EXCEPTION 'second change today must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'second change%' THEN RAISE; END IF; END;

  -- End today (allowed) and the other lane stays independent.
  PERFORM end_management_comp_overlay(o, new_id, t, admin, 'stepped down');
  IF (SELECT effective_to FROM user_management_comp_overlay_assignments WHERE id = new_id) <> t THEN RAISE EXCEPTION 'overlay must end today'; END IF;
  BEGIN PERFORM end_management_comp_overlay(o, new_id, t - 1, admin, 'x'); RAISE EXCEPTION 'past overlay end must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'past overlay end%' THEN RAISE; END IF; END;

  -- Scheduled tomorrow on the setter lane, cancelled cleanly.
  new_id := assign_management_comp_overlay(o, mgr, p_primary, 'setter', 1, t + 1, admin, 'setter lane');
  PERFORM cancel_management_comp_overlay(o, new_id, admin, 'not yet');
  IF (SELECT cancelled_at FROM user_management_comp_overlay_assignments WHERE id = new_id) IS NULL THEN RAISE EXCEPTION 'cancel must stamp'; END IF;
  BEGIN DELETE FROM user_management_comp_overlay_assignments WHERE id = new_id; RAISE EXCEPTION 'delete must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'delete must%' THEN RAISE; END IF; END;
END $$;

SELECT 'comp_plans_one_section assertions passed';
