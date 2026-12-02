-- report_role_access and report_schedules (tables of the retired report builder; nothing in app/ or lib/ reads them, the
-- saved/scheduled reports now live in saved_reports) each have one policy "FOR ALL ... USING (true) WITH CHECK (true)" for
-- every signed-in user: any user of any company could read or rewrite them. Neither table has an org_id column.
-- Both policies are altered to (false): signed-in browser clients get no rows and no writes; the service role (which the app
-- uses, and which bypasses RLS) is unaffected. No policy is removed and no data is touched.
--
-- Rollback:
--   ALTER POLICY "Users can view report access" ON public.report_role_access USING (true) WITH CHECK (true);
--   ALTER POLICY "Users can view report schedules" ON public.report_schedules USING (true) WITH CHECK (true);

-- Each ALTER runs only if its policy exists. Both exist in production (created outside the migration history), so there the
-- effect is identical to the plain ALTER; a database built from the migrations alone has neither policy, so nothing to tighten.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'report_role_access' AND policyname = 'Users can view report access') THEN
    ALTER POLICY "Users can view report access" ON public.report_role_access USING (false) WITH CHECK (false);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'report_schedules' AND policyname = 'Users can view report schedules') THEN
    ALTER POLICY "Users can view report schedules" ON public.report_schedules USING (false) WITH CHECK (false);
  END IF;
END
$do$;
