-- Minimal schema + migration 202612030120, then assertions. Run by run-deal-scope-team.sh (drops schema public).
DROP SCHEMA public CASCADE; CREATE SCHEMA public;
DROP SCHEMA IF EXISTS arx_private CASCADE; CREATE SCHEMA arx_private;
DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE users (id uuid PRIMARY KEY, org_id uuid, manager_user_id uuid, active boolean DEFAULT true);
CREATE TABLE leads (id uuid PRIMARY KEY, org_id uuid, closer_user_id uuid);
CREATE TABLE opportunities (id uuid PRIMARY KEY, org_id uuid, lead_id uuid, owner_user_id uuid, setter_user_id uuid, assigned_user_id uuid);
CREATE TABLE scheduled_appointments (id uuid PRIMARY KEY, opportunity_id uuid, closer_user_id uuid);
\i supabase/migrations/202612030120_deal_scope_team.sql
\i supabase/migrations/202612030120_deal_scope_team.sql

-- ids: 1x = company A people, 2x = company B, deals d0..
-- boss(10) -> mid(11) -> rep(12) -> (inactive)ex(13); loop pair 14 <-> 15; outsider(16) reports to nobody; 20 is in company B under boss(10)'s id (cross-company edge)
INSERT INTO users VALUES
 ('00000000-0000-4000-8000-000000000010','aaaaaaaa-0000-4000-8000-00000000000a',NULL,true),
 ('00000000-0000-4000-8000-000000000011','aaaaaaaa-0000-4000-8000-00000000000a','00000000-0000-4000-8000-000000000010',true),
 ('00000000-0000-4000-8000-000000000012','aaaaaaaa-0000-4000-8000-00000000000a','00000000-0000-4000-8000-000000000011',true),
 ('00000000-0000-4000-8000-000000000013','aaaaaaaa-0000-4000-8000-00000000000a','00000000-0000-4000-8000-000000000012',false),
 ('00000000-0000-4000-8000-000000000014','aaaaaaaa-0000-4000-8000-00000000000a','00000000-0000-4000-8000-000000000015',true),
 ('00000000-0000-4000-8000-000000000015','aaaaaaaa-0000-4000-8000-00000000000a','00000000-0000-4000-8000-000000000014',true),
 ('00000000-0000-4000-8000-000000000016','aaaaaaaa-0000-4000-8000-00000000000a',NULL,true),
 ('00000000-0000-4000-8000-000000000020','bbbbbbbb-0000-4000-8000-00000000000b','00000000-0000-4000-8000-000000000010',true);
INSERT INTO leads VALUES ('00000000-0000-4000-8000-0000000000e1','aaaaaaaa-0000-4000-8000-00000000000a','00000000-0000-4000-8000-000000000013');
INSERT INTO opportunities VALUES
 ('00000000-0000-4000-8000-0000000000d1','aaaaaaaa-0000-4000-8000-00000000000a',NULL,'00000000-0000-4000-8000-000000000012',NULL,NULL),  -- owned by the rep (level 2)
 ('00000000-0000-4000-8000-0000000000d2','aaaaaaaa-0000-4000-8000-00000000000a','00000000-0000-4000-8000-0000000000e1',NULL,NULL,NULL), -- closer on its lead = inactive ex-rep (level 3)
 ('00000000-0000-4000-8000-0000000000d3','aaaaaaaa-0000-4000-8000-00000000000a',NULL,'00000000-0000-4000-8000-000000000016',NULL,NULL), -- outsider's
 ('00000000-0000-4000-8000-0000000000d4','aaaaaaaa-0000-4000-8000-00000000000a',NULL,NULL,NULL,'00000000-0000-4000-8000-000000000011'),   -- assigned to the mid manager
 ('00000000-0000-4000-8000-0000000000d5','aaaaaaaa-0000-4000-8000-00000000000a',NULL,'00000000-0000-4000-8000-000000000014',NULL,NULL),   -- in the loop
 ('00000000-0000-4000-8000-0000000000d6','bbbbbbbb-0000-4000-8000-00000000000b',NULL,'00000000-0000-4000-8000-000000000020',NULL,NULL);   -- other company, owner reports to boss(10) by id
INSERT INTO scheduled_appointments VALUES ('00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-0000000000d3','00000000-0000-4000-8000-000000000012'); -- the rep is closer on the outsider's deal

DO $$
DECLARE a uuid := 'aaaaaaaa-0000-4000-8000-00000000000a'; boss uuid := '00000000-0000-4000-8000-000000000010'; mid uuid := '00000000-0000-4000-8000-000000000011';
  rep uuid := '00000000-0000-4000-8000-000000000012'; l1 uuid := '00000000-0000-4000-8000-000000000014'; got uuid[]; n int;
BEGIN
  SELECT array_agg(x) INTO got FROM arx_private.user_team_ids(a, boss) x;
  IF array_length(got,1) <> 4 THEN RAISE EXCEPTION 'boss team must be boss,mid,rep,ex (inactive kept, other company out): %', got; END IF;
  IF '00000000-0000-4000-8000-000000000020'::uuid = ANY(got) THEN RAISE EXCEPTION 'other company person leaked into the team'; END IF;
  SELECT count(*) INTO n FROM arx_private.user_team_ids(a, l1);
  IF n <> 2 THEN RAISE EXCEPTION 'a reporting loop (ended by the depth cap) must give both people once, got %', n; END IF;
  SELECT count(*) INTO n FROM arx_private.user_team_ids('bbbbbbbb-0000-4000-8000-00000000000b', boss);
  IF n <> 0 THEN RAISE EXCEPTION 'asking with the wrong company must be empty'; END IF;
  -- boss as team: d1 (rep owns), d2 (inactive ex closer), d3 (rep is appointment closer), d4 (assigned to mid) = 4; not d3's owner-only reading, not loop d5, not other company d6
  SELECT count(*) INTO n FROM public.deal_scope_ids(a, boss, true);
  IF n <> 4 THEN RAISE EXCEPTION 'boss team scope should be 4 deals, got %', n; END IF;
  SELECT count(*) INTO n FROM public.deal_scope_ids(a, boss, false);
  IF n <> 0 THEN RAISE EXCEPTION 'boss alone owns nothing, got %', n; END IF;
  -- the rep alone: d1 (owner) + d3 (appointment closer)
  SELECT count(*) INTO n FROM public.deal_scope_ids(a, rep, false);
  IF n <> 2 THEN RAISE EXCEPTION 'rep alone should see 2 deals, got %', n; END IF;
  -- mid as team: rep's d1, ex's d2, d3 via rep's appointment, own assigned d4
  SELECT count(*) INTO n FROM public.deal_scope_ids(a, mid, true);
  IF n <> 4 THEN RAISE EXCEPTION 'mid team scope should be 4, got %', n; END IF;
  -- narrowing to one deal
  SELECT count(*) INTO n FROM public.deal_scope_ids(a, rep, false, ARRAY['00000000-0000-4000-8000-0000000000d3']::uuid[]);
  IF n <> 1 THEN RAISE EXCEPTION 'single-deal check should find d3'; END IF;
  SELECT count(*) INTO n FROM public.deal_scope_ids(a, rep, false, ARRAY['00000000-0000-4000-8000-0000000000d5']::uuid[]);
  IF n <> 0 THEN RAISE EXCEPTION 'single-deal check must not find a stranger deal'; END IF;
  -- loop members see their loop deal
  SELECT count(*) INTO n FROM public.deal_scope_ids(a, l1, true);
  IF n <> 1 THEN RAISE EXCEPTION 'loop team should see the loop deal once, got %', n; END IF;
  RAISE NOTICE 'deal_scope_team assertions passed';
END $$;
