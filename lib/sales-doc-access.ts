import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { isBarredFromSalesDocAccess, isFieldRoleLike } from '@/lib/permissions'

/**
 * Server-side: resolve whether the user is barred from proposals, contracts, roof measure, etc.
 * Uses base role, custom role labels, and effective permission grants (Inside Sales preset).
 */
export async function resolveSalesDocAccessBarred(
  admin: SupabaseClient,
  userId: string,
  profile: { role: string; custom_role_id?: string | null },
  /** Already resolved for this same person by the caller. */
  known?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>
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

  const { permissionNames } = known ?? (await resolveEffectivePermissionNames(admin, userId, profile))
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
 * get_customer / get_job_summary list signed agreements only when it passes.
 *
 * Fails CLOSED: the custom role is read here strictly (org-scoped; a returned `error` or a missing row = barred), because
 * supabase-js returns `{ error }` instead of throwing and the shared readers treat an unreadable role as "no custom role",
 * which would make a "Setter" / "Inside Sales" custom role look unrestricted. Same classification as `resolveIsFieldRole`
 * + `resolveSalesDocAccessBarred` (isFieldRoleLike, then isBarredFromSalesDocAccess with the effective grants).
 */
export async function resolveSignedDocBarred(
  admin: SupabaseClient,
  profile: { id: string; role: string; org_id: string; custom_role_id?: string | null }
): Promise<boolean> {
  try {
    const role = String(profile.role || '').toLowerCase().trim()
    if (isFieldRoleLike({ role }) || isBarredFromSalesDocAccess(role)) return true
    let customRoleName: string | null = null
    let customRoleDisplayName: string | null = null
    if (profile.custom_role_id) {
      const { data, error } = await admin
        .from('custom_roles')
        .select('name, display_name')
        .eq('id', profile.custom_role_id)
        .eq('org_id', profile.org_id)
        .maybeSingle()
      if (error || !data) {
        console.error('[signed-doc-access] custom role unreadable; refusing signed documents', error?.message ?? 'missing role row')
        return true
      }
      customRoleName = (data.name as string | null) ?? null
      customRoleDisplayName = (data.display_name as string | null) ?? null
      if (isFieldRoleLike({ role, customRoleName, customRoleDisplayName })) return true
    }
    const { permissionNames } = await resolveEffectivePermissionNames(admin, profile.id, profile)
    return isBarredFromSalesDocAccess({ role: profile.role, customRoleName, customRoleDisplayName, permissionNames })
  } catch (e) {
    console.error('[signed-doc-access] check failed; refusing signed documents', e)
    return true
  }
}
