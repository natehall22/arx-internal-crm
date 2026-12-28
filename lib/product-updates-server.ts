/**
 * Who the viewer is, for the product updates on /whats-new (lib/product-updates.ts). Every answer comes from the reader the
 * page behind the link uses: the menu's own rules, permissions, company switches and the report list. Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { quickCreateFor } from '@/lib/home-actions'
import { visibleNavFor } from '@/lib/home-server'
import { resolveTodayViewer } from '@/lib/needs-doing'
import { resolveOpsAccess } from '@/lib/ops-access'
import { canAccessCustomerRecordsFromPermissionNames, canAccessJobBoardFromPermissionNames, canAccessReportsFromPermissionNames, isFieldRoleLike } from '@/lib/permissions'
import { PRODUCT_UPDATES, updatesFor, type ProductUpdate, type UpdatesViewer } from '@/lib/product-updates'
import { offeredTemplates } from '@/lib/reporting/offered'
import { buildReportContext, withBuilders } from '@/lib/reporting/run'
import { loadCrewSubIds } from '@/lib/time-tracking-db'
import { opensMyDay } from '@/lib/today'

type Profile = Parameters<typeof resolveTodayViewer>[2]

export async function loadUpdatesViewer(admin: SupabaseClient, userId: string, profile: Profile): Promise<UpdatesViewer> {
  const { perms, orgProfile, kind } = await resolveTodayViewer(admin, userId, profile)
  const nav = visibleNavFor({ profile: profile as never, perms, orgProfile })
  // A subcontractor's own login is not staff: no updates.
  const sub = String(profile.role) === 'sub'
  const pages = new Set(sub ? [] : [...nav.sections.flatMap((s) => [s.href, ...s.pages]), ...(nav.canvass ? ['/canvass'] : [])])
  const canReports = !sub && canAccessReportsFromPermissionNames(perms)
  const [ops, reportCtx, ledCrews] = await Promise.all([
    resolveOpsAccess(admin, userId, profile as never),
    // A failed read hides the report updates: never a card whose report would not open.
    canReports
      ? buildReportContext(admin, profile as never, perms).then((c) => withBuilders(admin, c)).catch((e) => { console.error('whats-new: report list not readable', e); return null })
      : null,
    !sub && orgProfile.features.servicePlans
      ? loadCrewSubIds(admin, profile.org_id, profile.id).then((c) => c.led.length).catch((e) => { console.error('whats-new: crews not readable', e); return 0 })
      : 0,
  ])
  const quickCreate = quickCreateFor({
    pages: Array.from(pages), fullAccess: perms.fullAccess, permissionNames: perms.permissionNames,
    quoteWord: orgProfile.terms.proposal || 'Quote', visitWord: orgProfile.terms.visit, visitEdit: false, tasks: false,
  })
  const crewOnly = opensMyDay({ ledCrews, canJobBoard: canAccessJobBoardFromPermissionNames(perms), kind })
  return {
    pages,
    fieldRole: isFieldRoleLike({ role: profile.role, customRoleName: perms.customRoleName, customRoleDisplayName: perms.customRoleDisplayName }),
    opensToday: pages.has('/today') && !crewOnly,
    crewOnly,
    leadsCrew: ledCrews > 0,
    canEditJobs: ops.canEditJobs,
    customerRecords: canAccessCustomerRecordsFromPermissionNames(perms),
    newQuote: !!quickCreate.quote,
    reports: new Set(reportCtx ? offeredTemplates(reportCtx).map((t) => t.key) : []),
    canExport: reportCtx?.canExport === true,
  }
}

export async function loadProductUpdates(admin: SupabaseClient, userId: string, profile: Profile, list: readonly ProductUpdate[] = PRODUCT_UPDATES): Promise<ProductUpdate[]> {
  return updatesFor(await loadUpdatesViewer(admin, userId, profile), list)
}
