-- Rollback of 202612260110_user_helpers_own_id_only.sql: the live definitions and grant as they were on 2026-12-26.

begin;

grant execute on function public.get_canvass_visible_user_ids(uuid) to authenticated;

create or replace function public.get_user_org_id(user_uuid uuid)
 returns uuid
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select u.org_id from public.users u
  where u.id = user_uuid
    and u.active is distinct from false
    and (u.role::text <> 'sub' or coalesce(u.is_super_admin, false));
$function$;

-- If the two-step migration (202612220600) is applied, its check stays on the next two; otherwise these are the live bodies exactly.
do $do$
declare
  v_two_step boolean := to_regprocedure('public.mfa_level_ok()') is not null;
begin
  execute format($def$
create or replace function public.get_user_role(user_uuid uuid)
 returns text
 language sql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
  SELECT role::TEXT FROM users WHERE id = user_uuid%s;
$function$
$def$, case when v_two_step then ' and public.mfa_level_ok()' else '' end);

  execute format($def$
create or replace function public.get_sub_id_for_user(user_uuid uuid)
 returns uuid
 language sql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
  SELECT id FROM sub_contractors WHERE user_id = user_uuid%s LIMIT 1;
$function$
$def$, case when v_two_step then ' and public.mfa_level_ok()' else '' end);
end;
$do$;

create or replace function public.is_admin_or_manager(user_uuid uuid)
 returns boolean
 language sql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
  SELECT COALESCE(role::text, '') IN (
    'admin',
    'owner',
    'regional_manager',
    'sales_manager',
    'regional_setter_manager',
    'setter_manager',
    'manager' -- legacy value in older environments
  )
  FROM users
  WHERE id = user_uuid;
$function$;

create or replace function public.user_has_permission(user_uuid uuid, permission_name text)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
DECLARE
  user_record RECORD;
BEGIN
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
