-- Database helpers answer only about the person asking (canvass isolation audit 2026-12-26, finding 6).
-- NOT APPLIED. Any signed-in person could hand these functions someone else's user id, in any company, and read back that person's
-- company, role, permissions, or a list of their company's user ids. Now a signed-in person gets an answer about their own id
-- only (null / false otherwise). Server code (service role) and SQL run directly in the database are unchanged.
-- Checked on the live database 2026-12-26: every row-security policy calls these with auth.uid() (220 + 17), no other function,
-- view or app code calls them, and get_canvass_visible_user_ids has no caller at all.
-- The function bodies are the live ones with the one check added. No app change needed; works before or after any deploy.
-- Rollback: run supabase/rollbacks/202612260110_user_helpers_own_id_only.rollback.sql (the live definitions of 2026-12-26).

begin;

revoke execute on function public.get_canvass_visible_user_ids(uuid) from public, anon, authenticated;

create or replace function public.get_user_org_id(user_uuid uuid)
 returns uuid
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select u.org_id from public.users u
  where u.id = user_uuid
    and (coalesce(auth.role(), 'service_role') = 'service_role' or user_uuid = auth.uid())
    and u.active is distinct from false
    and (u.role::text <> 'sub' or coalesce(u.is_super_admin, false));
$function$;

-- Keeps the return type the database has (text on the live one, the old role type on a copy built from the baseline schema).
do $do$
declare
  v_type text := pg_get_function_result('public.get_user_role(uuid)'::regprocedure);
begin
  execute format($def$
create or replace function public.get_user_role(user_uuid uuid)
 returns %1$s
 language sql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
  SELECT role::TEXT::%1$s FROM users WHERE id = user_uuid
    AND (coalesce(auth.role(), 'service_role') = 'service_role' or user_uuid = auth.uid());
$function$
$def$, v_type);
end;
$do$;

create or replace function public.user_has_permission(user_uuid uuid, permission_name text)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
DECLARE
  user_record RECORD;
BEGIN
  IF NOT coalesce(coalesce(auth.role(), 'service_role') = 'service_role' or user_uuid = auth.uid(), false) THEN RETURN FALSE; END IF;
  SELECT role, custom_role_id INTO user_record
  FROM users WHERE id = user_uuid;
  
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF user_record.role = 'admin' THEN RETURN TRUE; END IF;
  
  -- Check user-specific grants
  IF EXISTS (
    SELECT 1 FROM user_permissions up
    JOIN permissions p ON p.id = up.permission_id
    WHERE up.user_id = user_uuid AND p.name = permission_name
    AND (up.expires_at IS NULL OR up.expires_at > NOW())
  ) THEN RETURN TRUE; END IF;
  
  -- Check custom role
  IF user_record.custom_role_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM role_permissions rp
      JOIN permissions p ON p.id = rp.permission_id
      WHERE rp.role_id = user_record.custom_role_id
      AND (p.name = permission_name OR p.name = 'admin:full')
    ) THEN RETURN TRUE; END IF;
  END IF;
  
  -- Legacy role check
  RETURN CASE user_record.role
    WHEN 'manager' THEN permission_name IN (
      'canvass:view', 'leads:view', 'opportunities:view', 'opportunities:edit',
      'proposals:view', 'proposals:edit', 'contracts:view', 'contracts:send',
      'projects:view', 'reports:view_own', 'reports:view_team', 'reports:export',
      'teams:view', 'teams:create', 'teams:edit', 'users:view', 'users:manage_team',
      'scheduling:view', 'scheduling:manage_team', 'pricebook:view'
    )
    WHEN 'rep' THEN permission_name IN (
      'canvass:view', 'leads:view', 'opportunities:view', 'opportunities:edit',
      'proposals:view', 'proposals:edit', 'contracts:view', 'contracts:send',
      'projects:view', 'reports:view_own', 'teams:view', 'users:view',
      'scheduling:view', 'pricebook:view'
    )
    ELSE FALSE
  END;
END;
$function$;

commit;
