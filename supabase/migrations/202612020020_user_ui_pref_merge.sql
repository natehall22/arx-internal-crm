-- Change ONE key of users.ui_prefs inside a single UPDATE, so two saves of different keys (a section toggled on the Customer File
-- while an owner flips the job-page switch) can never overwrite each other. Additive (a new function); the app falls back to
-- read -> merge -> write until it is applied. The person must belong to the company given.
CREATE OR REPLACE FUNCTION public.set_user_ui_pref(p_user uuid, p_org uuid, p_key text, p_value jsonb)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH u AS (
    UPDATE public.users
       SET ui_prefs = jsonb_set(COALESCE(ui_prefs, '{}'::jsonb), ARRAY[p_key], p_value, true)
     WHERE id = p_user AND org_id = p_org
     RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM u);
$$;
REVOKE ALL ON FUNCTION public.set_user_ui_pref(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_user_ui_pref(uuid, uuid, text, jsonb) TO service_role;
