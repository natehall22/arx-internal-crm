/**
 * Today's "Needs you" list, loaded for one viewer: the ONE assembly behind the page (app/today) and behind the "Fix it" ring's
 * "is it still listed?" (app/api/needs-you/fix). A row clears by the rule that listed it because it is this same code, with the
 * viewer's own gates. Read-only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { hasFinancials } from '@/lib/financials-access'
import { loadTodayQueues, resolveTodayViewer } from '@/lib/needs-doing'
import { loadFixCaps, loadJobNames } from '@/lib/needs-fix-server'
import { buildNeedsYouList } from '@/lib/needs-you-strip'
import { loadWaitingForSignature } from '@/lib/signing/waiting'
import { isOwnerProfile } from '@/lib/super-admin'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { listWaiting } from '@/lib/threads/waiting'
import { readTodaySettings } from '@/lib/today-cards'
import { loadNeedsYouStrip } from '@/lib/today-cards-server'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import type { requireAuth } from '@/lib/auth'

type Profile = Awaited<ReturnType<typeof requireAuth>>['profile']
type Viewer = Awaited<ReturnType<typeof resolveTodayViewer>>

/** Owners and office get the company's schedule on Today, so its visits are not repeated as rows. Not a category-limited person. */
export const seesCompanySchedule = (profile: Profile, kind: Viewer['kind']): boolean => (kind === 'owner' || kind === 'ops') && !categoryScopeOf(profile).limited

export async function loadTodayNeeds(
  admin: SupabaseClient,
  userId: string,
  profile: Profile,
  viewer: Viewer,
  /** Reads the page already has in flight; left out, they are made here. */
  shared: { orgRow?: Promise<{ settings?: unknown } | null>; timeZone?: Promise<string>; crews?: Promise<unknown> } = {}
) {
  const { kind, perms, orgProfile } = viewer
  const office = kind === 'owner' || kind === 'ops'
  const orgRow = shared.orgRow ?? Promise.resolve(admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()).then((r) => r.data as { settings?: unknown } | null, () => null)
  const [todayQueues, waiting, signatures, timeZone, canOpenBilling, crews] = await Promise.all([
    loadTodayQueues(admin, profile, viewer),
    resolveThreadViewer(admin, profile).then((v) => listWaiting(admin, v)).catch(() => []),
    // Never rejects; a failed read is an empty queue.
    loadWaitingForSignature(admin, profile, perms),
    shared.timeZone ?? loadOrgTimeZone(admin, profile.org_id).catch(() => DEFAULT_TIMEZONE),
    office ? callerCanAccessJobBilling(admin, profile).catch(() => false) : Promise.resolve(false),
    // The page knows whether the schedule loaded; the check only needs to know it has one.
    shared.crews ?? Promise.resolve(seesCompanySchedule(profile, kind) ? true : null),
  ])
  const { queues, needsYou } = todayQueues
  // The counts from lists that already exist, each gated like the page it opens (owners and office only).
  const strip = await loadNeedsYouStrip(admin, profile, {
    kind, queues, unpaidInvoices: todayQueues.unpaidInvoices, canOpenBilling, financials: hasFinancials(perms),
    marginTarget: readTodaySettings((await orgRow)?.settings).marginTarget, categoryLimited: categoryScopeOf(profile).limited, perms, timeZone,
    stock: { equipment: orgProfile.features.equipment, inventory: orgProfile.features.inventory },
  }).catch((e) => { console.error('today: needs-you strip failed', e); return [] })
  // A failed caps read links nothing that needs a permission.
  const caps = office ? await loadFixCaps(admin, userId, profile as never).catch(() => ({ edit: false, billing: false })) : { edit: false, billing: false }
  const jobIds = [...(needsYou?.jobs.map((j) => j.jobId) ?? []), ...queues.flatMap((q) => q.items.flatMap((i) => (i.jobId ? [i.jobId] : i.href.startsWith('/ops/jobs/') ? [i.href.slice('/ops/jobs/'.length)] : [])))]
  const needs = buildNeedsYouList({
    queues, health: needsYou, names: await loadJobNames(admin, profile.org_id, jobIds), strip, caps, canFixPayPlans: isOwnerProfile(profile), waiting, signatures,
    inSchedule: [...(queues.some((q) => q.id === 'today-appointments') ? ['today-appointments'] : []), ...(crews ? ['todays-visits'] : [])],
  })
  return { todayQueues, signatures, needs }
}
