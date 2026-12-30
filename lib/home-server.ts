/**
 * Who may see which Quick create items and shortcuts on the home screens. Server only. Reads no business data: the menu rules
 * (lib/nav-context.ts + lib/nav-config.ts) and, for service companies, whether this person may edit visits.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { shortcutCounts, shortcutsFor, type HomeShortcut } from '@/lib/home-shortcuts'
import type { CardData } from '@/lib/dashboard-cards'
import { resolveTodayViewer } from '@/lib/needs-doing'
import type { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { mayOpenJobProfit } from '@/lib/job-profit-access'
import { mayOpenBills } from '@/lib/trade-bills-access'
import { quickCreateFor, type QuickCreateData } from '@/lib/home-actions'
import { menuGroups, visibleNav, type MenuItem } from '@/lib/nav-config'
import { navContextFor } from '@/lib/nav-context'
import { clientOrgProfile, type loadOrgProfile } from '@/lib/org-profile'
import { isPayWeekEnabled } from '@/lib/payroll-flag'
import { resolveServicePlanAccess } from '@/lib/service-plans-access'
import { isSuperAdmin } from '@/lib/super-admin'

type Profile = Parameters<typeof resolveServicePlanAccess>[2] & { role: string; is_super_admin?: boolean | null }

type NavArgs = { profile: Profile; perms: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>; orgProfile: Awaited<ReturnType<typeof loadOrgProfile>> }

function navFor({ profile, perms, orgProfile }: NavArgs) {
  const ctx = navContextFor({
    role: profile.role, superAdmin: isSuperAdmin(profile as never), fullAccess: perms.fullAccess, permissionNames: perms.permissionNames, permsReady: true,
    customRoleName: perms.customRoleName, customRoleDisplayName: perms.customRoleDisplayName,
    features: orgProfile.features, profile: clientOrgProfile(orgProfile), payWeek: isPayWeekEnabled(),
    jobProfit: mayOpenJobProfit(profile as never, perms),
    bills: orgProfile.features.tradeBills && mayOpenBills(profile as never, perms).see,
  })
  return { ctx, ...visibleNav(ctx) }
}

/** The menu this person sees, decided on the server by the menu's own rules. */
export function visibleNavFor(args: NavArgs) {
  const { sections, canvass, admin } = navFor(args)
  return { sections, canvass, admin }
}

export async function loadHomeActions(
  admin: SupabaseClient,
  args: { userId: string; profile: Profile; perms: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>; orgProfile: Awaited<ReturnType<typeof loadOrgProfile>> }
): Promise<{ items: MenuItem[]; quickCreate: QuickCreateData }> {
  const { profile, perms, orgProfile } = args
  const client = clientOrgProfile(orgProfile)
  const { ctx, ...nav } = navFor(args)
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

/**
 * The Dashboard's shortcut tiles (moved from Today, 2026-12-23) for anyone who opens it: their own menu, so no new access. Reads no
 * business data; the counts come off the cards the page already loaded. A failed read is no tiles, never a failed page.
 */
export async function loadDashboardShortcuts(admin: SupabaseClient, userId: string, profile: Parameters<typeof resolveTodayViewer>[2]): Promise<(cards: readonly CardData[]) => HomeShortcut[]> {
  try {
    const { perms, orgProfile, kind } = await resolveTodayViewer(admin, userId, profile)
    const home = await loadHomeActions(admin, { userId, profile: profile as never, perms, orgProfile })
    return (cards) => shortcutsFor(kind, home.items, shortcutCounts(cards, orgProfile.terms))
  } catch (e) {
    console.error('dashboard: shortcuts failed', e)
    return () => []
  }
}
