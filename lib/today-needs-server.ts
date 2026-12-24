/**
 * Today's "Needs you" list, loaded for one viewer: the ONE assembly behind the page (app/today) and behind the "Fix it" ring's
 * "is it still listed?" (app/api/needs-you/fix). A row clears by the rule that listed it because it is this same code, with the
 * viewer's own gates. The check reads only the lists that can hold its row, and every item of them (not the page's first few).
 * Every read is watched: one that failed makes the list `partial`, which is never "fixed" and never "all caught up". Read-only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { hasFinancials } from '@/lib/financials-access'
import { withEveryRow } from '@/lib/list-cap'
import { loadTodayQueues, resolveTodayViewer } from '@/lib/needs-doing'
import { loadFixCaps, loadJobNames } from '@/lib/needs-fix-server'
import { rowType } from '@/lib/needs-target'
import { buildNeedsYouList } from '@/lib/needs-you-strip'
import { watchReads } from '@/lib/read-watch'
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

/** The queues behind one row type; `health` = data health (job, appointment and pay-plan rows). */
function readsFor(type: string): Set<string> {
  if (type === 'appointment' || type === 'plan' || type === 'ended-plans') return new Set(['health'])
  if (type === 'lots') return new Set(['jobs-to-schedule'])
  // Counts are worked out from the unpaid and AI lists, and give way to the rows that already say the same.
  if (type.startsWith('count:')) return new Set(['unpaid-invoices', 'ai-changes', 'unsigned-proposals'])
  return new Set([type])
}

export async function loadTodayNeeds(
  admin: SupabaseClient,
  userId: string,
  profile: Profile,
  viewer: Viewer,
  /** Reads the page already has in flight; left out, they are made here. */
  shared: { orgRow?: Promise<{ settings?: unknown } | null>; timeZone?: Promise<string>; crews?: Promise<unknown> } = {},
  /** Check one row: only its lists are read. */
  row?: string
) {
  const { kind, perms, orgProfile } = viewer
  const office = kind === 'owner' || kind === 'ops'
  const type = row ? rowType(row) : null
  const only = type ? readsFor(type) : undefined
  const counts = !type || type.startsWith('count:')
  const watch = watchReads(admin)
  const db = watch.client
  let failed = false
  /** A read with its own fallback: the fallback stands, and the list says it is partial. */
  const or = <T>(read: Promise<T>, fallback: T, what: string): Promise<T> => read.catch((e) => { console.error(`today: ${what} failed`, e); failed = true; return fallback })
  const load = async () => {
    const orgRow = shared.orgRow ?? or(Promise.resolve(db.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()).then((r) => r.data as { settings?: unknown } | null), null, 'company settings')
    const [todayQueues, waiting, signatures, timeZone, canOpenBilling, crews] = await Promise.all([
      loadTodayQueues(db, profile, viewer, only),
      !type || type === 'waiting' ? or(resolveThreadViewer(db, profile).then((v) => listWaiting(db, v)), [], 'messages') : [],
      !type || type === 'signature' ? loadWaitingForSignature(db, profile, perms) : { items: [], total: 0, mayOpenForms: false, maySend: false },
      shared.timeZone ?? or(loadOrgTimeZone(db, profile.org_id), DEFAULT_TIMEZONE, 'time zone'),
      office ? or(callerCanAccessJobBilling(db, profile), false, 'billing access') : false,
      // The page knows whether the schedule loaded; the check only needs to know it has one.
      shared.crews ?? Promise.resolve(seesCompanySchedule(profile, kind) ? true : null),
    ])
    const { queues, needsYou } = todayQueues
    // The counts from lists that already exist, each gated like the page it opens (owners and office only).
    const strip = counts
      ? await or(loadNeedsYouStrip(db, profile, {
        kind, queues, unpaidInvoices: todayQueues.unpaidInvoices, canOpenBilling, financials: hasFinancials(perms),
        marginTarget: readTodaySettings((await orgRow)?.settings).marginTarget, categoryLimited: categoryScopeOf(profile).limited, perms, timeZone,
        stock: { equipment: orgProfile.features.equipment, inventory: orgProfile.features.inventory },
      }), [], 'counts')
      : []
    // A failed caps read links nothing that needs a permission.
    const caps = office ? await or(loadFixCaps(db, userId, profile as never), { edit: false, billing: false, canJobBoard: false }, 'permissions') : { edit: false, billing: false }
    const jobIds = [...(needsYou?.jobs.map((j) => j.jobId) ?? []), ...queues.flatMap((q) => q.items.flatMap((i) => (i.jobId ? [i.jobId] : i.href.startsWith('/ops/jobs/') ? [i.href.slice('/ops/jobs/'.length)] : [])))]
    const needs = buildNeedsYouList({
      queues, health: needsYou, names: await loadJobNames(db, profile.org_id, jobIds), strip, caps, canFixPayPlans: isOwnerProfile(profile), waiting, signatures,
      inSchedule: [...(queues.some((q) => q.id === 'today-appointments') ? ['today-appointments'] : []), ...(crews ? ['todays-visits'] : [])],
    })
    return { todayQueues, signatures, needs: { ...needs, partial: needs.partial || failed || watch.failed() } }
  }
  return row ? withEveryRow(load) : load()
}
