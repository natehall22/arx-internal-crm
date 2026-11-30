-- Minimal schema + migration 202612010070, then assertions. Run by run-assign-primary-comp-plan.sh (drops schema public).
DROP SCHEMA public CASCADE; CREATE SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE users (id uuid PRIMARY KEY, org_id uuid, role text, active boolean DEFAULT true);
CREATE TABLE comp_plans (id uuid PRIMARY KEY, org_id uuid, plan_purpose text DEFAULT 'primary', is_active boolean DEFAULT true, applicable_roles text[]);
CREATE TABLE user_comp_plans (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, user_id uuid, comp_plan_id uuid, replaced_assignment_id uuid,
  effective_from date, effective_to date, override_percentage numeric, created_by_user_id uuid, change_reason text);
\i supabase/migrations/202612010070_assign_primary_comp_plan_any_role.sql
\i supabase/migrations/202612010070_assign_primary_comp_plan_any_role.sql

INSERT INTO users VALUES
 ('00000000-0000-4000-8000-0000000000a1','11111111-1111-4111-8111-111111111111','admin',true),
 ('00000000-0000-4000-8000-0000000000a2','11111111-1111-4111-8111-111111111111','field_tech',true),
 ('00000000-0000-4000-8000-0000000000a3','22222222-2222-4222-8222-222222222222','field_tech',true);
INSERT INTO comp_plans VALUES
 ('00000000-0000-4000-8000-0000000000b1','11111111-1111-4111-8111-111111111111','primary',true,'{}'),
 ('00000000-0000-4000-8000-0000000000b2','11111111-1111-4111-8111-111111111111','primary',true,ARRAY['sales_rep']),
 ('00000000-0000-4000-8000-0000000000b3','11111111-1111-4111-8111-111111111111','primary',false,'{}'),
 ('00000000-0000-4000-8000-0000000000b4','11111111-1111-4111-8111-111111111111','management_overlay',true,'{}');

DO $$
DECLARE o uuid := '11111111-1111-4111-8111-111111111111'; admin uuid := '00000000-0000-4000-8000-0000000000a1';
  tech uuid := '00000000-0000-4000-8000-0000000000a2'; other uuid := '00000000-0000-4000-8000-0000000000a3';
  p_empty uuid := '00000000-0000-4000-8000-0000000000b1'; p_sales uuid := '00000000-0000-4000-8000-0000000000b2';
  p_off uuid := '00000000-0000-4000-8000-0000000000b3'; p_overlay uuid := '00000000-0000-4000-8000-0000000000b4';
  d date := (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date + 2; ok boolean;
BEGIN
  PERFORM assign_primary_comp_plan(o, admin, p_empty, d, NULL, admin, 'empty roles = anyone');
  PERFORM assign_primary_comp_plan(o, tech, p_sales, d, NULL, admin, 'roles set, not matching, still allowed');
  FOREACH ok IN ARRAY ARRAY[false] LOOP
    BEGIN PERFORM assign_primary_comp_plan(o, other, p_empty, d, NULL, admin, 'x'); RAISE EXCEPTION 'other company user must be refused';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'other company%' THEN RAISE; END IF; END;
    BEGIN PERFORM assign_primary_comp_plan(o, admin, p_off, d + 5, NULL, admin, 'x'); RAISE EXCEPTION 'inactive plan must be refused';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'inactive plan%' THEN RAISE; END IF; END;
    BEGIN PERFORM assign_primary_comp_plan(o, admin, p_overlay, d + 5, NULL, admin, 'x'); RAISE EXCEPTION 'overlay plan must be refused';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'overlay plan%' THEN RAISE; END IF; END;
  END LOOP;
  IF (SELECT count(*) FROM user_comp_plans) <> 2 THEN RAISE EXCEPTION 'exactly the two valid assignments must exist'; END IF;
END $$;
SELECT 'assign_primary_comp_plan assertions passed';
