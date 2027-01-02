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
import { PRODUCT_UPDATES, unseenUpdates, updatesFor, type ProductUpdate, type UpdatesViewer } from '@/lib/product-updates'
import { offeredTemplates } from '@/lib/reporting/offered'
import { buildReportContext, withBuilders } from '@/lib/reporting/run'
import { loadCrewSubIds } from '@/lib/time-tracking-db'
import { opensCanvass, opensMyDay } from '@/lib/today'

type Profile = Parameters<typeof resolveTodayViewer>[2]
/** What the caller already read for this same person (Today): never read twice. */
export type KnownViewer = Awaited<ReturnType<typeof resolveTodayViewer>>

/** Everything except the report list (`reports` empty, `canExport` false until `addReports` runs). */
async function loadBaseViewer(admin: SupabaseClient, userId: string, profile: Profile, known?: KnownViewer) {
  const { perms, orgProfile, kind } = known ?? (await resolveTodayViewer(admin, userId, profile))
  const nav = visibleNavFor({ profile: profile as never, perms, orgProfile })
  // A subcontractor's own login is not staff: no updates.
  const sub = String(profile.role) === 'sub'
  const pages = new Set(sub ? [] : [...nav.sections.flatMap((s) => [s.href, ...s.pages]), ...(nav.canvass ? ['/canvass'] : [])])
  // A failed crew read is remembered: the sign-in landing must not treat a crew lead as office staff.
  let crewsUnread = false
  const [ops, ledCrews] = await Promise.all([
    resolveOpsAccess(admin, userId, profile as never, perms),
    !sub && orgProfile.features.servicePlans
      ? loadCrewSubIds(admin, profile.org_id, profile.id).then((c) => c.led.length).catch((e) => { console.error('whats-new: crews not readable', e); crewsUnread = true; return 0 })
      : 0,
  ])
  const quickCreate = quickCreateFor({
    pages: Array.from(pages), fullAccess: perms.fullAccess, permissionNames: perms.permissionNames,
    quoteWord: orgProfile.terms.proposal || 'Quote', visitWord: orgProfile.terms.visit, visitEdit: false, tasks: false,
  })
  const crewOnly = opensMyDay({ ledCrews, canJobBoard: canAccessJobBoardFromPermissionNames(perms), kind })
  const canvassToday = opensCanvass(kind, orgProfile.features)
  const viewer: UpdatesViewer = {
    pages,
    fieldRole: isFieldRoleLike({ role: profile.role, customRoleName: perms.customRoleName, customRoleDisplayName: perms.customRoleDisplayName }),
    opensToday: pages.has('/today') && !crewOnly && !canvassToday,
    crewOnly,
    canvassToday,
    leadsCrew: ledCrews > 0,
    canEditJobs: ops.canEditJobs,
    rollsOn: !!orgProfile.features.lateRolls,
    customerRecords: canAccessCustomerRecordsFromPermissionNames(perms),
    newQuote: !!quickCreate.quote,
    quoteLinks: !!orgProfile.features.quoteApproval,
    reports: new Set(),
    canExport: false,
  }

  // The report list, read once and only when asked for; builder accounts only when a card asks about them.
  // A failed read hides the report updates: never a card whose report would not open.
  let context: Promise<Awaited<ReturnType<typeof buildReportContext>> | null> | null = null
  let level: ProductUpdate['needs']
  const addReports = async (needs: NonNullable<ProductUpdate['needs']>) => {
    if (sub || !canAccessReportsFromPermissionNames(perms) || level === 'builders' || level === needs) return
    level = needs
    context ??= buildReportContext(admin, profile as never, perms, orgProfile).catch((e) => { console.error('whats-new: report list not readable', e); return null })
    let ctx = await context
    if (ctx && needs === 'builders') ctx = await withBuilders(admin, ctx).catch((e) => { console.error('whats-new: builders not readable', e); return null })
    if (!ctx) return
    viewer.reports = new Set(offeredTemplates(ctx).map((t) => t.key))
    viewer.canExport = ctx.canExport === true
  }
  return { viewer, sub, crewsUnread, addReports }
}

export async function loadProductUpdates(admin: SupabaseClient, userId: string, profile: Profile, list: readonly ProductUpdate[] = PRODUCT_UPDATES): Promise<ProductUpdate[]> {
  const { viewer, addReports } = await loadBaseViewer(admin, userId, profile)
  await addReports('builders')
  return updatesFor(viewer, list)
}

/**
 * Is there an update added since `seen` that this person can open? Newest first, stops at the first; nothing new = no reads.
 * `landing` (sign-in) counts new features only, and never for field roles, crew leads or phone-canvass people.
 */
export async function hasUnseenUpdate(
  admin: SupabaseClient,
  userId: string,
  profile: Profile,
  seen: string | null | undefined,
  opts: { landing?: boolean; known?: KnownViewer; list?: readonly ProductUpdate[] } = {}
): Promise<boolean> {
  const candidates = unseenUpdates(seen, opts.list).filter((u) => !opts.landing || u.kind === 'feature')
  if (candidates.length === 0) return false
  const { viewer, sub, crewsUnread, addReports } = await loadBaseViewer(admin, userId, profile, opts.known)
  if (sub || (opts.landing && (viewer.fieldRole || viewer.leadsCrew || viewer.canvassToday || crewsUnread))) return false
  for (const u of candidates) {
    if (u.needs) await addReports(u.needs)
    if (u.for(viewer)) return true
  }
  return false
}
