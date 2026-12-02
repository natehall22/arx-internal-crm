-- Self-contained test for migration 202612010180 (mini schema, not the full app schema).
-- Run via supabase/tests/run-delete-user-if-no-history.sh against a THROWAWAY local Postgres.
\set ON_ERROR_STOP on
DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
END $$;

CREATE TABLE users (id uuid PRIMARY KEY, org_id uuid NOT NULL, is_super_admin boolean DEFAULT false,
  manager_user_id uuid REFERENCES users(id) ON DELETE SET NULL, UNIQUE (org_id, id));
CREATE TABLE user_permissions (id serial PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE, granted_by uuid REFERENCES users(id) ON DELETE SET NULL);
CREATE TABLE team_closer_queue (id serial PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE payroll_payout_lines (id serial PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE payroll_bonus_lines (id serial PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE leads (id serial PRIMARY KEY, owner_user_id uuid REFERENCES users(id) ON DELETE SET NULL, pin_attributed_user_id uuid);
CREATE TABLE time_entries (id serial PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE RESTRICT);
CREATE TABLE activities (id serial PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE SET NULL, mentioned_user_ids uuid[]);
CREATE TABLE orgs (id uuid PRIMARY KEY, settings jsonb);
CREATE TABLE crews (id serial PRIMARY KEY, members uuid[]);
CREATE TABLE crew_members (id serial PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE canvass_territory_users (id serial PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE canvass_knocks (id serial PRIMARY KEY, user_id uuid);  -- no FK, like prod
CREATE TABLE job_cost_lines (id serial PRIMARY KEY, created_by uuid REFERENCES users(id) ON DELETE SET NULL);
-- composite FK like prod's user_manager_assignments (org_id, user_id)
CREATE TABLE user_manager_assignments (id serial PRIMARY KEY, org_id uuid, user_id uuid, UNIQUE (org_id, user_id), FOREIGN KEY (org_id, user_id) REFERENCES users(org_id, id) ON DELETE RESTRICT);
INSERT INTO users(id, org_id) VALUES ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-00000000000a');
INSERT INTO orgs VALUES ('00000000-0000-0000-0000-00000000000a', '{}'), ('00000000-0000-0000-0000-00000000000b', '{}');

\i supabase/migrations/202612010180_delete_user_if_no_history.sql

\set org '''00000000-0000-0000-0000-00000000000a'''
\set other '''00000000-0000-0000-0000-00000000000b'''
\set actor '''00000000-0000-0000-0000-0000000000a1'''

CREATE FUNCTION pg_temp.fresh(uid text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO users(id, org_id) VALUES (uid::uuid, '00000000-0000-0000-0000-00000000000a');
  INSERT INTO user_permissions(user_id) VALUES (uid::uuid);
  INSERT INTO team_closer_queue(user_id) VALUES (uid::uuid);
$$;
CREATE FUNCTION pg_temp.try(uid text, org text DEFAULT '00000000-0000-0000-0000-00000000000a') RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.delete_user_if_no_history(uid::uuid, org::uuid, '00000000-0000-0000-0000-0000000000a1')
$$;
CREATE FUNCTION pg_temp.expect(label text, got jsonb, want_code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(got->>'code', CASE WHEN (got->>'ok')::boolean THEN 'ok' END) IS DISTINCT FROM want_code THEN
    RAISE EXCEPTION 'FAIL %: got % want %', label, got, want_code;
  END IF;
END $$;

-- 1. zero history: deleted, and its grants / closer row went with it
SELECT pg_temp.fresh('00000000-0000-0000-0000-000000000001');
SELECT pg_temp.expect('zero history', pg_temp.try('00000000-0000-0000-0000-000000000001'), 'ok');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE id='00000000-0000-0000-0000-000000000001')
     OR EXISTS (SELECT 1 FROM user_permissions WHERE user_id='00000000-0000-0000-0000-000000000001')
     OR EXISTS (SELECT 1 FROM team_closer_queue WHERE user_id='00000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'FAIL zero history left rows behind'; END IF; END $$;

-- 2. history in each category refuses, and nothing is touched (grants stay)
DO $$
DECLARE
  cases text[][] := ARRAY[
    ARRAY['payroll_payout_lines','INSERT INTO payroll_payout_lines(user_id) VALUES (%L)'],
    ARRAY['payroll_bonus_lines','INSERT INTO payroll_bonus_lines(user_id) VALUES (%L)'],
    ARRAY['time_entries','INSERT INTO time_entries(user_id) VALUES (%L)'],
    ARRAY['leads owner','INSERT INTO leads(owner_user_id) VALUES (%L)'],
    ARRAY['leads pin (no FK)','INSERT INTO leads(pin_attributed_user_id) VALUES (%L)'],
    ARRAY['activities','INSERT INTO activities(user_id) VALUES (%L)'],
    ARRAY['canvass_knocks (no FK)','INSERT INTO canvass_knocks(user_id) VALUES (%L)'],
    ARRAY['created_by','INSERT INTO job_cost_lines(created_by) VALUES (%L)'],
    ARRAY['uuid[] mentioned','INSERT INTO activities(mentioned_user_ids) VALUES (ARRAY[gen_random_uuid(), %L::uuid])'],
    ARRAY['orgs.settings nested id','UPDATE orgs SET settings = jsonb_build_object(''notification_settings'', jsonb_build_object(''t'', jsonb_build_array(%L))) WHERE id = ''00000000-0000-0000-0000-00000000000a'''],
    ARRAY['composite fk table','INSERT INTO user_manager_assignments(org_id, user_id) VALUES (''00000000-0000-0000-0000-00000000000a'', %L)']
  ];
  i int; uid uuid; r jsonb;
BEGIN
  FOR i IN 1 .. array_length(cases, 1) LOOP
    uid := gen_random_uuid();
    PERFORM pg_temp.fresh(uid::text);
    EXECUTE format(cases[i][2], uid);
    r := pg_temp.try(uid::text);
    IF r->>'code' IS DISTINCT FROM 'has_history' OR r->>'reason' IS DISTINCT FROM 'history' THEN RAISE EXCEPTION 'FAIL %: %', cases[i][1], r; END IF;
    UPDATE orgs SET settings = '{}';
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = uid) OR NOT EXISTS (SELECT 1 FROM user_permissions WHERE user_id = uid) THEN
      RAISE EXCEPTION 'FAIL %: refused delete still removed rows', cases[i][1]; END IF;
  END LOOP;
END $$;

-- 2b. setup-only references refuse with reason setup_only; a settings id in ANOTHER company's row does not count
DO $$
DECLARE
  cases text[][] := ARRAY[
    ARRAY['crew member','INSERT INTO crew_members(user_id) VALUES (%L)'],
    ARRAY['territory','INSERT INTO canvass_territory_users(user_id) VALUES (%L)'],
    ARRAY['manager','INSERT INTO users(id, org_id, manager_user_id) VALUES (gen_random_uuid(), ''00000000-0000-0000-0000-00000000000a'', %L)'],
    ARRAY['crews.members uuid[]','INSERT INTO crews(members) VALUES (ARRAY[%L::uuid])']
  ];
  i int; uid uuid; r jsonb;
BEGIN
  FOR i IN 1 .. array_length(cases, 1) LOOP
    uid := gen_random_uuid();
    PERFORM pg_temp.fresh(uid::text);
    EXECUTE format(cases[i][2], uid);
    r := pg_temp.try(uid::text);
    IF r->>'code' IS DISTINCT FROM 'has_history' OR r->>'reason' IS DISTINCT FROM 'setup_only' THEN
      RAISE EXCEPTION 'FAIL setup-only %: %', cases[i][1], r; END IF;
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = uid) THEN RAISE EXCEPTION 'FAIL setup-only % deleted', cases[i][1]; END IF;
  END LOOP;
  -- setup reference + real history together = history
  uid := gen_random_uuid();
  PERFORM pg_temp.fresh(uid::text);
  INSERT INTO crew_members(user_id) VALUES (uid);
  INSERT INTO time_entries(user_id) VALUES (uid);
  IF pg_temp.try(uid::text)->>'reason' IS DISTINCT FROM 'history' THEN RAISE EXCEPTION 'FAIL mixed refs'; END IF;
  -- other company's settings naming them: not this person's company row, so no history
  uid := gen_random_uuid();
  PERFORM pg_temp.fresh(uid::text);
  UPDATE orgs SET settings = jsonb_build_object('x', uid::text) WHERE id = '00000000-0000-0000-0000-00000000000b';
  IF pg_temp.try(uid::text)->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'FAIL other-org settings blocked'; END IF;
  UPDATE orgs SET settings = '{}';
END $$;

-- 3. guards: self, super admin, other company, missing
SELECT pg_temp.expect('self', public.delete_user_if_no_history('00000000-0000-0000-0000-0000000000a1', :org, :actor), 'self');
INSERT INTO users(id, org_id, is_super_admin) VALUES ('00000000-0000-0000-0000-000000000002', :org, true);
SELECT pg_temp.expect('super admin', pg_temp.try('00000000-0000-0000-0000-000000000002'), 'super_admin');
SELECT pg_temp.fresh('00000000-0000-0000-0000-000000000003');
SELECT pg_temp.expect('other company', pg_temp.try('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000b'), 'not_found');
SELECT pg_temp.expect('missing', pg_temp.try('00000000-0000-0000-0000-0000000000ff'), 'not_found');

-- 4. partial failure cannot strip grants: an unlisted RESTRICT reference appears after the check would have passed.
--    (the check also sees it, so force the late failure with a trigger on user_permissions deletes)
CREATE TABLE unlisted_ref (id serial PRIMARY KEY, who uuid REFERENCES users(id) ON DELETE RESTRICT);
-- not covered by the loose list but caught by the catalog scan:
SELECT pg_temp.fresh('00000000-0000-0000-0000-000000000004');
INSERT INTO unlisted_ref(who) VALUES ('00000000-0000-0000-0000-000000000004');
SELECT pg_temp.expect('unlisted fk table found by catalog', pg_temp.try('00000000-0000-0000-0000-000000000004'), 'has_history');
-- a delete that blows up inside the function rolls back whole: grants survive
SELECT pg_temp.fresh('00000000-0000-0000-0000-000000000005');
CREATE FUNCTION boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
CREATE TRIGGER users_boom BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION boom();
DO $$ BEGIN
  BEGIN PERFORM pg_temp.try('00000000-0000-0000-0000-000000000005'); RAISE EXCEPTION 'FAIL expected boom';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'boom' THEN RAISE; END IF; END;
  IF NOT EXISTS (SELECT 1 FROM user_permissions WHERE user_id='00000000-0000-0000-0000-000000000005')
     OR NOT EXISTS (SELECT 1 FROM users WHERE id='00000000-0000-0000-0000-000000000005') THEN
    RAISE EXCEPTION 'FAIL failed delete stripped grants'; END IF;
END $$;
DROP TRIGGER users_boom ON users;

-- 5. only service_role may run it
DO $$ BEGIN
  IF has_function_privilege('anon', 'public.delete_user_if_no_history(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.delete_user_if_no_history(uuid,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.delete_user_if_no_history(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL grants'; END IF; END $$;

\echo REPORT: all assertions passed
