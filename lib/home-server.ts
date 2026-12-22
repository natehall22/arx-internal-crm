/**
 * Who may see which Quick create items and shortcuts on the home screens. Server only. Reads no business data: the menu rules
 * (lib/nav-context.ts + lib/nav-config.ts) and, for service companies, whether this person may edit visits.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { quickCreateFor, type QuickCreateData } from '@/lib/home-actions'
import { menuGroups, visibleNav, type MenuItem } from '@/lib/nav-config'
import { navContextFor } from '@/lib/nav-context'
import { clientOrgProfile, type loadOrgProfile } from '@/lib/org-profile'
import { isPayWeekEnabled } from '@/lib/payroll-flag'
import { resolveServicePlanAccess } from '@/lib/service-plans-access'
import { isSuperAdmin } from '@/lib/super-admin'

type Profile = Parameters<typeof resolveServicePlanAccess>[2] & { role: string; is_super_admin?: boolean | null }

export async function loadHomeActions(
  admin: SupabaseClient,
  args: { userId: string; profile: Profile; perms: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>; orgProfile: Awaited<ReturnType<typeof loadOrgProfile>>; teamStatus?: boolean }
): Promise<{ items: MenuItem[]; quickCreate: QuickCreateData }> {
  const { profile, perms, orgProfile } = args
  const client = clientOrgProfile(orgProfile)
  const ctx = navContextFor({
    role: profile.role, superAdmin: isSuperAdmin(profile as never), fullAccess: perms.fullAccess, permissionNames: perms.permissionNames, permsReady: true,
    customRoleName: perms.customRoleName, customRoleDisplayName: perms.customRoleDisplayName,
    features: orgProfile.features, profile: client, payWeek: isPayWeekEnabled(), teamStatus: args.teamStatus,
  })
  const nav = visibleNav(ctx)
  const items = menuGroups(nav, client.nav.order).flatMap((g) => g.items)
  const visitEdit = orgProfile.features.servicePlans
    ? (await resolveServicePlanAccess(admin, args.userId, profile).catch(() => null))?.edit === true
    : false
  const quickCreate = quickCreateFor({
    pages: nav.sections.flatMap((s) => [s.href, ...s.pages]),
    fullAccess: ctx.fullAccess, permissionNames: ctx.permissionNames,
    quoteWord: orgProfile.terms.proposal || 'Quote', visitWord: orgProfile.terms.visit, visitEdit, tasks: orgProfile.features.reminders === true,
  })
  return { items, quickCreate }
}
