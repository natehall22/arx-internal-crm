import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveEffectivePermissionNames, resolveIsFieldRole } from '@/lib/effective-permissions'
import { isBarredFromSalesDocAccess } from '@/lib/permissions'

/**
 * Server-side: resolve whether the user is barred from proposals, contracts, roof measure, etc.
 * Uses base role, custom role labels, and effective permission grants (Inside Sales preset).
 */
export async function resolveSalesDocAccessBarred(
  admin: SupabaseClient,
  userId: string,
  profile: { role: string; custom_role_id?: string | null }
): Promise<boolean> {
  if (isBarredFromSalesDocAccess(profile.role)) {
    return true
  }

  let customRoleName: string | null = null
  let customRoleDisplayName: string | null = null
  if (profile.custom_role_id) {
    const { data: customRole } = await admin
      .from('custom_roles')
      .select('name, display_name')
      .eq('id', profile.custom_role_id)
      .maybeSingle()
    customRoleName = customRole?.name ?? null
    customRoleDisplayName = customRole?.display_name ?? null
  }

  const { permissionNames } = await resolveEffectivePermissionNames(admin, userId, profile)
  return isBarredFromSalesDocAccess({
    role: profile.role,
    customRoleName,
    customRoleDisplayName,
    permissionNames,
  })
}

/**
 * THE gate for opening a signed document (contract / agreement PDF, pre-CRM contract upload) as staff: a field role (setter,
 * canvasser, inside sales, field tech — by slug or custom-role name) or anyone barred from sales docs is refused. It is the
 * rule `GET /api/files/object` applies to `org/<org>/contracts/…` and opportunity contract uploads, and the AI connector's
 * get_customer / get_job_summary list signed agreements only when it passes. A failed read refuses (fail closed).
 */
export async function resolveSignedDocBarred(
  admin: SupabaseClient,
  profile: { id: string; role: string; org_id: string; custom_role_id?: string | null }
): Promise<boolean> {
  try {
    if (await resolveIsFieldRole(admin, profile)) return true
    return await resolveSalesDocAccessBarred(admin, profile.id, { role: profile.role, custom_role_id: profile.custom_role_id ?? null })
  } catch {
    return true
  }
}
