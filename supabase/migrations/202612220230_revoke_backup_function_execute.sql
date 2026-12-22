-- Security batch S5 (2026-12-22, audit 04-infra L6): backup-schema functions are not callable by API roles.
--
-- NOT APPLIED. Apply by hand in the Supabase SQL editor when the owner is present.
--
-- Checked live 2026-12-22 (SELECT only): release_backups has 98 functions, all owned by postgres; 33 still carry the default
-- ACL (EXECUTE to PUBLIC, so anon and authenticated inherit it); none has an explicit grant to anon, authenticated or
-- service_role. payroll_backup has no functions today. Neither schema grants USAGE to anon / authenticated and neither is
-- exposed to PostgREST, so this is defence in depth, not a live hole.
--
-- Who still runs them: the owner from the SQL editor (postgres, the owner, is never affected by these revokes). No app code
-- calls a backup-schema function (grep of app/ lib/ scripts/, 2026-12-22).
--
-- Only these two schemas are touched; public-schema functions and policies are left alone (another branch owns them).
-- Default privileges are NOT changed: the built-in PUBLIC EXECUTE on new functions can only be removed globally, which would
-- reach the public schema. A new backup function should end with its own REVOKE (as most already do).
--
-- Rollback (restores the 2026-12-22 state for the 33 functions that had the default ACL; the other 65 already had PUBLIC
-- revoked by their own migrations, so granting PUBLIC back to every function would be wider than before):
--   Not needed for function behaviour (postgres keeps EXECUTE). If a caller other than postgres breaks, grant it directly:
--   GRANT EXECUTE ON FUNCTION release_backups.<name>(<args>) TO <role>;
--   Full revert to "everything PUBLIC" (wider than today, use only if unsure what broke):
--   DO $$ DECLARE s text; BEGIN FOREACH s IN ARRAY ARRAY['release_backups','payroll_backup'] LOOP
--     IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = s) THEN
--       EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA %I TO PUBLIC', s); END IF; END LOOP; END $$;

BEGIN;

DO $$
DECLARE
  s text;
BEGIN
  FOREACH s IN ARRAY ARRAY['release_backups', 'payroll_backup'] LOOP
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = s) THEN
      EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA %I FROM PUBLIC, anon, authenticated', s);
    END IF;
  END LOOP;
END $$;

-- Check: must return 0 rows.
--   SELECT n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname IN ('release_backups', 'payroll_backup')
--     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));

COMMIT;
