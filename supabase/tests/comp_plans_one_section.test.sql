-- Minimal schema + migration 202612070040, then assertions. Run by run-comp-plans-one-section.sh (drops schema public).
DROP SCHEMA IF EXISTS arx_private CASCADE;
DROP SCHEMA public CASCADE; CREATE SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE orgs (id uuid PRIMARY KEY, timezone text, settings jsonb, original_brand boolean DEFAULT false);
CREATE TABLE users (id uuid PRIMARY KEY, org_id uuid, role text, active boolean DEFAULT true, full_name text, UNIQUE (org_id, id));
CREATE TABLE comp_plans (id uuid PRIMARY KEY, org_id uuid, plan_purpose text DEFAULT 'primary', is_active boolean DEFAULT true,
  applicable_roles text[], UNIQUE (org_id, id));
CREATE TABLE user_comp_plans (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, user_id uuid, comp_plan_id uuid,
  replaced_assignment_id uuid, effective_from date, effective_to date, override_percentage numeric, created_by_user_id uuid,
  change_reason text, created_at timestamptz DEFAULT now(),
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
CREATE TABLE payroll_periods (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, status text, cutoff_at timestamptz,
  lock_claimed_at timestamptz, lock_claim_token uuid);
-- As in production (202608070001): the version table refuses update/delete through this function.
CREATE OR REPLACE FUNCTION reject_management_overlay_version_mutation() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'management compensation overlay versions are immutable; insert a new effective-dated version'; END $$;
CREATE TRIGGER trg_reject_management_overlay_version_update BEFORE UPDATE OR DELETE ON management_comp_overlay_plan_versions
FOR EACH ROW EXECUTE FUNCTION reject_management_overlay_version_mutation();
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

-- ---------------------------------------------------------------------------------------------------------------------
-- L3: the replace exception is a transaction flag from the assign function, never a reason text.
DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  mgr uuid := '00000000-0000-4000-8000-0000000000a3'; p_overlay uuid := '00000000-0000-4000-8000-0000000000b3';
  t date := arx_private.org_today('11111111-1111-4111-8111-111111111111'); r uuid;
BEGIN
  INSERT INTO user_management_comp_overlay_assignments (org_id, user_id, comp_plan_id, lane, effective_from, created_by_user_id, change_reason)
  VALUES (o, mgr, p_overlay, 'setter', t - 40, admin, 'seed L3') RETURNING id INTO r;
  BEGIN
    UPDATE user_management_comp_overlay_assignments SET effective_to = t - 1, ended_at = now(), ended_by_user_id = admin,
      end_reason = 'Replaced by scheduled overlay: sneaky' WHERE id = r;
    RAISE EXCEPTION 'magic reason must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'magic reason%' THEN RAISE; END IF; END;
  -- A flag naming ANOTHER row does not open this one.
  PERFORM set_config('arx.overlay_replace', gen_random_uuid()::text, true);
  BEGIN
    UPDATE user_management_comp_overlay_assignments SET effective_to = t - 1, ended_at = now(), ended_by_user_id = admin, end_reason = 'x' WHERE id = r;
    RAISE EXCEPTION 'wrong flag must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'wrong flag%' THEN RAISE; END IF; END;
  PERFORM set_config('arx.overlay_replace', '', true);
END $$;

-- M2 + L4 (primary): same-day undo restores the predecessor's EARLIER end, not open-ended; guards hold.
DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  rep uuid := '00000000-0000-4000-8000-0000000000a4'; p1 uuid := '00000000-0000-4000-8000-0000000000b1';
  p2 uuid := '00000000-0000-4000-8000-0000000000b2';
  t date := arx_private.org_today('11111111-1111-4111-8111-111111111111'); first_id uuid; today_id uuid; r record;
BEGIN
  INSERT INTO user_comp_plans (org_id, user_id, comp_plan_id, effective_from, created_by_user_id, change_reason)
  VALUES (o, rep, p1, t - 30, admin, 'seed M2') RETURNING id INTO first_id;
  PERFORM end_primary_comp_plan(o, first_id, t + 10, admin, 'leaving on the 10th');
  today_id := assign_primary_comp_plan(o, rep, p2, t, NULL, admin, 'moved today');
  IF (SELECT effective_to FROM user_comp_plans WHERE id = first_id) <> t - 1 THEN RAISE EXCEPTION 'predecessor must end yesterday'; END IF;
  PERFORM cancel_scheduled_primary_comp_plan(o, today_id, admin, 'wrong person');
  SELECT * INTO r FROM user_comp_plans WHERE id = first_id;
  IF r.effective_to <> t + 10 OR r.end_reason <> 'leaving on the 10th' OR r.ended_by_user_id <> admin THEN
    RAISE EXCEPTION 'undo must restore the earlier end record (got % / %)', r.effective_to, r.end_reason;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM primary_comp_plan_assignment_cancellations WHERE assignment_id = today_id AND cancellation_reason = 'wrong person') THEN
    RAISE EXCEPTION 'undo must be recorded with its reason';
  END IF;

  -- A row that started today but was made earlier is not "today's change": no undo.
  today_id := assign_primary_comp_plan(o, rep, p2, t, NULL, admin, 'again');
  UPDATE user_comp_plans SET created_at = now() - interval '3 days' WHERE id = today_id;
  BEGIN PERFORM cancel_scheduled_primary_comp_plan(o, today_id, admin, 'x'); RAISE EXCEPTION 'old row must not be undone';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'old row%' THEN RAISE; END IF; END;
  UPDATE user_comp_plans SET created_at = now() WHERE id = today_id;
  -- Settled pay on/after today blocks the undo.
  INSERT INTO payroll_periods (org_id, status, cutoff_at) VALUES (o, 'locked', now() + interval '1 day');
  BEGIN PERFORM cancel_scheduled_primary_comp_plan(o, today_id, admin, 'x'); RAISE EXCEPTION 'settled pay must block undo';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'settled pay must%' THEN RAISE; END IF; END;
  DELETE FROM payroll_periods WHERE org_id = o;
  PERFORM cancel_scheduled_primary_comp_plan(o, today_id, admin, 'fine now');
END $$;

-- M2 + L4 (team override): replace today over a row with a later end, undo the same day, the end comes back.
DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  mgr uuid := '00000000-0000-4000-8000-0000000000a3'; p_primary uuid := '00000000-0000-4000-8000-0000000000b2';
  p_overlay uuid := '00000000-0000-4000-8000-0000000000b3';
  t date := arx_private.org_today('11111111-1111-4111-8111-111111111111'); old_id uuid; new_id uuid; r record;
BEGIN
  SELECT id INTO old_id FROM user_management_comp_overlay_assignments WHERE user_id = mgr AND lane = 'setter' AND change_reason = 'seed L3';
  PERFORM end_management_comp_overlay(o, old_id, t + 20, admin, 'ends on the 20th');
  new_id := assign_management_comp_overlay(o, mgr, p_primary, 'setter', 2, t, admin, 'replace today');
  SELECT * INTO r FROM user_management_comp_overlay_assignments WHERE id = old_id;
  IF r.effective_to <> t - 1 THEN RAISE EXCEPTION 'predecessor with a later end must end yesterday'; END IF;
  PERFORM cancel_management_comp_overlay(o, new_id, admin, 'undo today');
  SELECT * INTO r FROM user_management_comp_overlay_assignments WHERE id = old_id;
  IF r.effective_to <> t + 20 OR r.end_reason <> 'ends on the 20th' THEN RAISE EXCEPTION 'overlay undo must restore the later end (got %)', r.effective_to; END IF;
  IF (SELECT cancellation_reason FROM user_management_comp_overlay_assignments WHERE id = new_id) <> 'undo today' THEN RAISE EXCEPTION 'undo reason kept'; END IF;
  -- A hand-written cancel of a row that started today is still refused (only the function's flag opens it).
  new_id := assign_management_comp_overlay(o, mgr, p_primary, 'setter', 2, t, admin, 'replace today again');
  BEGIN
    UPDATE user_management_comp_overlay_assignments SET cancelled_at = now(), cancelled_by_user_id = admin, cancellation_reason = 'x' WHERE id = new_id;
    RAISE EXCEPTION 'direct same-day cancel must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'direct same-day%' THEN RAISE; END IF; END;
END $$;

-- M2 (team override rate): undo today's rate change; kept in the audit table; old or used changes are refused.
DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  p_overlay uuid := '00000000-0000-4000-8000-0000000000b3';
  t date := arx_private.org_today('11111111-1111-4111-8111-111111111111'); v uuid; v_old uuid; v_used uuid;
BEGIN
  INSERT INTO management_comp_overlay_plan_versions (org_id, comp_plan_id, lane, override_percent, effective_from, created_by_user_id, change_reason)
  VALUES (o, p_overlay, 'closer', 2, t, admin, 'raised') RETURNING id INTO v;
  BEGIN DELETE FROM management_comp_overlay_plan_versions WHERE id = v; RAISE EXCEPTION 'direct delete must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'direct delete%' THEN RAISE; END IF; END;
  PERFORM cancel_management_overlay_version(o, v, admin, 'typo');
  IF EXISTS (SELECT 1 FROM management_comp_overlay_plan_versions WHERE id = v) THEN RAISE EXCEPTION 'version must be gone'; END IF;
  IF (SELECT version_snapshot->>'override_percent' FROM management_overlay_version_cancellations WHERE version_id = v)::numeric <> 2 THEN
    RAISE EXCEPTION 'full snapshot must be kept';
  END IF;
  -- A change that started today but was made earlier has been paying: refused.
  INSERT INTO management_comp_overlay_plan_versions (org_id, comp_plan_id, lane, override_percent, effective_from, created_at, created_by_user_id, change_reason)
  VALUES (o, p_overlay, 'setter', 3, t, now() - interval '2 days', admin, 'old') RETURNING id INTO v_old;
  BEGIN PERFORM cancel_management_overlay_version(o, v_old, admin, 'x'); RAISE EXCEPTION 'old version must not be undone';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'old version%' THEN RAISE; END IF; END;
  -- A change someone was put on the same day: undo the assignment first.
  SELECT id INTO v_used FROM management_comp_overlay_plan_versions WHERE comp_plan_id = '00000000-0000-4000-8000-0000000000b2' AND lane = 'setter' AND effective_from = t;
  BEGIN PERFORM cancel_management_overlay_version(o, v_used, admin, 'x'); RAISE EXCEPTION 'used version must not be undone';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'used version%' THEN RAISE; END IF; END;
  -- Another company cannot undo it.
  BEGIN PERFORM cancel_management_overlay_version('22222222-2222-4222-8222-222222222222', v_old, '00000000-0000-4000-8000-0000000000c1', 'x');
    RAISE EXCEPTION 'another company must be refused';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'another company%' THEN RAISE; END IF; END;
END $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Re-review: N1 (rate in use from a later date), N2 (ended / turned off), N3 (live Approve claim), N5 (later plan).
INSERT INTO users (id, org_id, role, active, full_name) VALUES
 ('00000000-0000-4000-8000-0000000000a5','11111111-1111-4111-8111-111111111111','sales_rep',true,'Pat Rep'),
 ('00000000-0000-4000-8000-0000000000a6','11111111-1111-4111-8111-111111111111','sales_rep',true,'Quinn Rep');

DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  mgr uuid := '00000000-0000-4000-8000-0000000000a3'; p_overlay uuid := '00000000-0000-4000-8000-0000000000b3';
  t date := arx_private.org_today('11111111-1111-4111-8111-111111111111'); v uuid; a uuid;
BEGIN
  -- N1 probe: a version scheduled for t+3, an assignment from t+5 reuses it, undoing the version is refused.
  INSERT INTO management_comp_overlay_plan_versions (org_id, comp_plan_id, lane, override_percent, effective_from, created_by_user_id, change_reason)
  VALUES (o, p_overlay, 'closer', 1.25, t + 3, admin, 'scheduled') RETURNING id INTO v;
  a := assign_management_comp_overlay(o, mgr, p_overlay, 'closer', 1.25, t + 5, admin, 'reuses the scheduled rate');
  IF (SELECT count(*) FROM management_comp_overlay_plan_versions WHERE comp_plan_id = p_overlay AND lane = 'closer' AND effective_from = t + 5) <> 0 THEN
    RAISE EXCEPTION 'probe setup: the assign must reuse the t+3 version';
  END IF;
  BEGIN PERFORM cancel_management_overlay_version(o, v, admin, 'x'); RAISE EXCEPTION 'version in use must not be undone';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Someone is on this rate from %. Undo that first.' THEN RAISE; END IF; END;
  IF NOT EXISTS (SELECT 1 FROM management_comp_overlay_plan_versions WHERE id = v) THEN RAISE EXCEPTION 'version must still be there'; END IF;
  -- Once the assignment is cancelled the version can go.
  PERFORM cancel_management_comp_overlay(o, a, admin, 'not yet');
  PERFORM cancel_management_overlay_version(o, v, admin, 'not yet either');
END $$;

DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  pat uuid := '00000000-0000-4000-8000-0000000000a5'; quinn uuid := '00000000-0000-4000-8000-0000000000a6';
  mgr uuid := '00000000-0000-4000-8000-0000000000a3';
  p1 uuid := '00000000-0000-4000-8000-0000000000b1'; p2 uuid := '00000000-0000-4000-8000-0000000000b2';
  t date := arx_private.org_today('11111111-1111-4111-8111-111111111111'); a uuid; b uuid;
BEGIN
  -- N2: end, then undo.
  a := assign_primary_comp_plan(o, pat, p1, t, NULL, admin, 'today');
  PERFORM end_primary_comp_plan(o, a, t, admin, 'left today');
  BEGIN PERFORM cancel_scheduled_primary_comp_plan(o, a, admin, 'x'); RAISE EXCEPTION 'ended row must not be undone';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'This was ended after it started. End the old plan instead.' THEN RAISE; END IF; END;

  -- N2: deactivated (the deactivation trigger ends the plan today), then undo.
  a := assign_primary_comp_plan(o, quinn, p1, t, NULL, admin, 'today');
  UPDATE users SET active = false WHERE id = quinn;
  UPDATE user_comp_plans SET effective_to = t WHERE id = a;   -- what record_user_payroll_active_history does
  BEGIN PERFORM cancel_scheduled_primary_comp_plan(o, a, admin, 'x'); RAISE EXCEPTION 'deactivated-and-ended row must not be undone';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'This was ended after it started. End the old plan instead.' THEN RAISE; END IF; END;
  -- Turned off without an end on the row: still refused.
  UPDATE user_comp_plans SET effective_to = NULL WHERE id = a;
  BEGIN PERFORM cancel_scheduled_primary_comp_plan(o, a, admin, 'x'); RAISE EXCEPTION 'inactive person must not be undone';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'This person is turned off%' THEN RAISE; END IF; END;
  UPDATE users SET active = true WHERE id = quinn;

  -- N5: a later plan blocks the undo with a plain message naming the person.
  b := assign_primary_comp_plan(o, quinn, p2, t + 2, NULL, admin, 'later');
  BEGIN PERFORM cancel_scheduled_primary_comp_plan(o, a, admin, 'x'); RAISE EXCEPTION 'later plan must block the undo';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Quinn Rep has another plan starting %. Cancel that one first.' THEN RAISE; END IF; END;
  PERFORM cancel_scheduled_primary_comp_plan(o, b, admin, 'cancel the later one');

  -- N3: a live Approve claim counts as settled.
  INSERT INTO payroll_periods (org_id, status, cutoff_at, lock_claimed_at, lock_claim_token) VALUES (o, 'open', now() + interval '2 days', now(), gen_random_uuid());
  BEGIN PERFORM cancel_scheduled_primary_comp_plan(o, a, admin, 'x'); RAISE EXCEPTION 'live claim must block the undo';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'pay for today is already settled' THEN RAISE; END IF; END;
  -- A stale claim (older than 15 minutes) does not.
  UPDATE payroll_periods SET lock_claimed_at = now() - interval '20 minutes' WHERE org_id = o;
  PERFORM cancel_scheduled_primary_comp_plan(o, a, admin, 'undo now');
  DELETE FROM payroll_periods WHERE org_id = o;

  -- N2 (team override): end, then undo.
  a := assign_management_comp_overlay(o, mgr, p2, 'closer', 1, t + 1, admin, 'tomorrow');
  PERFORM cancel_management_comp_overlay(o, a, admin, 'drop tomorrow one');
END $$;

-- N2 (team override, started today): end today, then undo is refused.
DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  mgr uuid := '00000000-0000-4000-8000-0000000000a3'; p2 uuid := '00000000-0000-4000-8000-0000000000b2';
  t date := arx_private.org_today('11111111-1111-4111-8111-111111111111'); a uuid; cur uuid;
BEGIN
  -- Clear today's setter-lane row from earlier blocks so a fresh one can start today.
  SELECT id INTO cur FROM user_management_comp_overlay_assignments WHERE user_id = mgr AND lane = 'setter' AND effective_from = t AND cancelled_at IS NULL;
  IF cur IS NOT NULL THEN PERFORM cancel_management_comp_overlay(o, cur, admin, 'clear'); END IF;
  a := assign_management_comp_overlay(o, mgr, p2, 'setter', 2, t, admin, 'today');
  PERFORM end_management_comp_overlay(o, a, t, admin, 'ends today');
  BEGIN PERFORM cancel_management_comp_overlay(o, a, admin, 'x'); RAISE EXCEPTION 'ended override must not be undone';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'This was ended after it started. End the old plan instead.' THEN RAISE; END IF; END;
END $$;

SELECT 'comp_plans_one_section assertions passed';
