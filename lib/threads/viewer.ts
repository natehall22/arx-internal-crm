import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveOpsAccess } from '@/lib/ops-access'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { resolveCategoryScope } from '@/lib/category-scope'
import { isSuperAdmin } from '@/lib/super-admin'
import { isInsideSalesRoleLike } from '@/lib/inside-sales-follow-up'
import { isFieldRoleLike } from '@/lib/permissions'
import type { ThreadViewer } from '@/lib/threads/visibility'

export type ViewerProfile = {
  id: string
  org_id: string
  role: string
  custom_role_id?: string | null
  is_super_admin?: boolean | null
  active?: boolean | null
  /** Work category limit (lib/category-scope.ts). Present on a full user row; a partial profile without it is read once. */
  category_limit?: string[] | null
}

const MANAGER_LIKE = new Set(['manager', 'sales_manager', 'regional_manager', 'operations'])
const CLOSER_LIKE = new Set(['rep', 'sales_rep', 'closer'])

/** The one place a user becomes a ThreadViewer (the thing every thread read/write rule takes). */
export async function resolveThreadViewer(
  admin: SupabaseClient,
  profile: ViewerProfile,
  /** The person's permissions when the caller already resolved them. */
  known?: Parameters<typeof resolveOpsAccess>[3]
): Promise<ThreadViewer> {
  const role = String(profile.role || '').toLowerCase().trim()
  const [customRole, ops, pricingBarred] = await Promise.all([
    profile.custom_role_id ? admin.from('custom_roles').select('name, display_name').eq('id', profile.custom_role_id).maybeSingle() : null,
    resolveOpsAccess(admin, profile.id, { role: profile.role, custom_role_id: profile.custom_role_id ?? null }, known),
    resolveSalesDocAccessBarred(admin, profile.id, { role: profile.role, custom_role_id: profile.custom_role_id ?? null }, known),
  ])
  const customRoleName: string | null = customRole?.data?.name ?? null
  const customRoleDisplayName: string | null = customRole?.data?.display_name ?? null
  const insideSales = isInsideSalesRoleLike({ role, customRoleName, customRoleDisplayName })
  const ownerLike = isOrgSuperuserRoleSlug(role) || isSuperAdmin(profile)
  const categoryScope = await resolveCategoryScope(admin, profile)
  return {
    userId: profile.id,
    orgId: profile.org_id,
    ownerLike,
    jobBoard: ops.canJobBoard,
    jobEdit: ops.canEditJobs,
    jobFinancials: ops.canViewJobFinancials,
    managerLike: MANAGER_LIKE.has(role),
    closerLike: CLOSER_LIKE.has(role),
    // Setters/canvassers see only deals they set or own; inside sales work the whole queue (but never pricing/production).
    setterLike: (role === 'setter' || role === 'canvasser') && !insideSales,
    pricingBarred,
    insideSales,
    fieldRoleLike: isFieldRoleLike({ role, customRoleName, customRoleDisplayName }),
    categoryScope,
  }
}
