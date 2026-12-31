/** May this person see someone's sold dollars in Team Coaching? One rule for the card and the table. */
import { categoryScopeOf } from '@/lib/category-scope'
import { isCloserScoped } from '@/lib/deal-scope'
import type { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import { isFieldRoleLike } from '@/lib/permissions'

type Perms = Awaited<ReturnType<typeof resolveEffectivePermissionNames>>
type Profile = Parameters<typeof categoryScopeOf>[0] & Parameters<typeof isCloserScoped>[0] & { id: string; role: string; is_super_admin?: boolean | null }

/**
 * As Reports: reports:financials, or a closer's own sales. Never a field role, whatever they were granted, nor a person limited to some work
 * categories (these totals are not cut by category).
 */
export function seesCoachDollars(profile: Profile, perms: Perms, userId: string): boolean {
  const fieldRole = !profile.is_super_admin && isFieldRoleLike({ role: profile.role, customRoleName: perms.customRoleName, customRoleDisplayName: perms.customRoleDisplayName })
  const own = userId === profile.id && isCloserScoped(profile)
  return !fieldRole && !categoryScopeOf(profile).limited && (own || (!isCloserScoped(profile) && hasFinancials(perms)))
}
