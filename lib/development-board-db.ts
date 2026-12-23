/** Database side of the Development board (server only; rules in lib/development-board.ts). Everything company-scoped through orgDb. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadAgreementStatuses } from '@/lib/development-agreements-db'
import { loadWorkToBillByJob } from '@/lib/lot-work-db'
import { loadLotBudgetsSafe } from '@/lib/lot-budget-db'
import { chunks } from '@/lib/id-chunks'
import { isMissingColumn } from '@/lib/supabase/errors'
import { developmentKey } from '@/lib/properties'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { closerCustomerIds, ownJobIds, type OwnScope } from '@/lib/closer-scope'
import { buildBoard, type BoardData, type BoardProperty } from '@/lib/development-board'
import { activeTrades, loadOrgTrades } from '@/lib/org-trades'
import { ymdInZone } from '@/lib/service-plans'
import { buildLanding } from '@/lib/development-landing'
import { loadLotFacts } from '@/lib/lot-stage-db'
import { loadPoRequiredBuilders } from '@/lib/lot-jobs'
import { loadJobCatchUpSettings } from '@/lib/job-catch-up-db'
import { orgDb } from '@/lib/supabase/org-db'
import { loadDevelopmentPriceLists, loadPriceLists } from '@/lib/price-list-server'

const CHUNK = 100
/** One screen's worth: a company with more lots than this narrows by builder / development first (the page says so). */
export const BOARD_MAX_LOTS = 1500

async function inChunks<T>(ids: string[], read: (chunk: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await read(ids.slice(i, i + CHUNK))
    if (error) throw error
    out.push(...((data ?? []) as T[]))
  }
  return out
}

/** `%` and `_` in a name must match themselves in ILIKE. */
const likeExact = (name: string) => name.replace(/[\\%_]/g, (c) => `\\${c}`)

/**
 * The board for a builder and/or development (filtered IN the query, so a big company narrows before the cap, not after).
 * Over the cap the first lots are shown and `total` says how many match.
 */
export async function loadDevelopmentBoard(admin: SupabaseClient, orgId: string, filter: { customerId?: string; /** Several builders at once (the Builders list); ignored when customerId is set. */ customerIds?: string[]; development?: string; /** The viewer's own-records scope (`ownScopeOfProfile`): a closer gets only their own builders' lots, without lots that carry another rep's job. */ own?: OwnScope } = {}, caps: { canSendAgreement?: boolean; canEditPo?: boolean; withMoney?: boolean; canMakeJobs?: boolean; canSchedule?: boolean; /** May see builder PO budgets (lotMoneyAccess, like the lot job card). */ budgetMoney?: boolean; /** May set them (jobs:edit + budgetMoney). */ canEditBudget?: boolean; /** Owners and admins: load the development price-list picker. */ canSetPriceList?: boolean } = {}): Promise<BoardData> {
  const db = orgDb(admin, orgId)
  const own = filter.own?.scoped ? filter.own : null
  // Decided BEFORE the cap below, so a closer's own lots are never crowded out by other people's. A failed read = no builders.
  const ownBuilders = own ? Array.from((await closerCustomerIds(admin, own)) ?? []) : null
  const read = (builderIds: string[] | null) => {
    let q = db.from('properties').select('id, customer_id, community, lot, address_text', { count: 'exact' }).eq('active', true).not('community', 'is', null).neq('community', '')
    if (filter.customerId) q = q.eq('customer_id', filter.customerId)
    else if (filter.customerIds) q = q.in('customer_id', filter.customerIds.length ? filter.customerIds : ['00000000-0000-0000-0000-000000000000'])
    if (builderIds) q = q.in('customer_id', builderIds)
    if (filter.development) q = q.ilike('community', likeExact(filter.development.replace(/\s+/g, ' ').trim()))
    return q.order('community', { ascending: true }).order('id', { ascending: true }).limit(BOARD_MAX_LOTS)
  }
  // A closer can have hundreds of customers: asked for in parts (one long list of ids is refused by the server), then put back in order.
  const parts = ownBuilders ? await Promise.all(chunks(ownBuilders).map((ids) => read(ids))) : [await read(null)]
  const error = parts.find((r) => r.error)?.error
  const props = ownBuilders ? parts.flatMap((r) => (r.data ?? []) as BoardProperty[]).sort((a, b) => String(a.community).localeCompare(String(b.community)) || a.id.localeCompare(b.id)).slice(0, BOARD_MAX_LOTS) : parts[0].data
  const count = ownBuilders ? parts.reduce((n, r) => n + (r.count ?? 0), 0) : parts[0].count
  if (error) throw error
  // The same active-lot rule as the builder file's count (lotCountOf): a blank development name is not a lot.
  let properties = ((props ?? []) as BoardProperty[]).filter((p) => developmentKey(p.community) !== '')
  let total = count ?? properties.length
  const truncated = total > properties.length

  const [orgTrades, tz] = await Promise.all([loadOrgTrades(admin, orgId), loadOrgTimeZone(admin, orgId)])
  const trades = activeTrades(orgTrades).map((t) => ({ slug: t.slug, label: t.label }))
  const today = ymdInZone(new Date(), tz)
  // Every live job and crew on each lot, read by property (a job with no crews yet still counts): the same reader the lot job page uses.
  const facts = await loadLotFacts(admin, orgId, properties.map((p) => p.id), today, { withMoney: caps.withMoney === true })
  if (own) {
    // A lot with another rep's job (or a crew on one) is that rep's work: the whole lot is left out, never shown in part.
    const jobsOn = (id: string) => Array.from(new Set([...(facts.get(id)?.jobs ?? []).map((j) => j.id), ...(facts.get(id)?.crews ?? []).map((c) => c.job_id).filter((x): x is string => !!x)]))
    const mine = await ownJobIds(admin, own, properties.flatMap((p) => jobsOn(p.id)))
    const before = properties.length
    properties = properties.filter((p) => jobsOn(p.id).every((j) => mine.has(j)))
    total -= before - properties.length
    const kept = new Set(properties.map((p) => p.id))
    for (const id of Array.from(facts.keys())) if (!kept.has(id)) facts.delete(id)
  }
  const customerIds = Array.from(new Set(properties.map((p) => p.customer_id)))
  const customers = await inChunks<{ id: string; name: string | null; pricebook_id?: string | null }>(customerIds, (ids) => db.from('customers').select(caps.canSetPriceList ? 'id, name, pricebook_id' : 'id, name').in('id', ids)).catch(async (e) => {
    // Before the customer price-list column: names only (the picker then shows "the builder's list" without a name).
    if (!caps.canSetPriceList || !isMissingColumn(e as { code?: string; message?: string }, 'pricebook_id')) throw e
    return inChunks<{ id: string; name: string | null }>(customerIds, (ids) => db.from('customers').select('id, name').in('id', ids))
  })
  const names = new Map(customers.map((c) => [c.id, c.name ?? 'Customer']))
  const lots = buildBoard(properties, facts, names, trades, (at) => ymdInZone(new Date(at), tz))
  // Each lot's job: the builder's PO # (shown to everyone who sees the board) and, with money access, the work not yet invoiced.
  const lotJobIds = Array.from(new Set(lots.map((l) => l.jobId).filter((j): j is string => !!j)))
  const poByJob = new Map<string, string>()
  if (lotJobIds.length) {
    let rows: Array<{ id: string; customer_po?: string | null }> = []
    try {
      rows = await inChunks<{ id: string; customer_po?: string | null }>(lotJobIds, (ids) => db.from('production_jobs').select('id, customer_po').in('id', ids))
    } catch (e) {
      if (!isMissingColumn(e as { code?: string; message?: string }, 'customer_po')) throw e
    }
    for (const r of rows) if (r.customer_po?.trim()) poByJob.set(r.id, r.customer_po.trim())
  }
  const work = caps.withMoney && lotJobIds.length ? await loadWorkToBillByJob(admin, orgId, lotJobIds) : null
  // Builder PO budgets, money access only. Before the migration (or on a read failure) every budget line is hidden; nothing blocks.
  const budgets = caps.budgetMoney ? await loadLotBudgetsSafe(admin, orgId, lotJobIds) : null
  // Builders with "Requires a PO to invoice" on (default off). A failed read shows no "PO needed" chip; the invoice doors still refuse on it.
  const poRequired = await loadPoRequiredBuilders(admin, orgId, customerIds).catch((e) => {
    console.error('[developments] PO setting read failed', e)
    return new Set<string>()
  })
  const filled = lots.map((l) => ({ ...l, po: l.jobId ? poByJob.get(l.jobId) ?? null : null, poRequired: poRequired.has(l.customerId), workCents: work ? (l.jobId ? work.get(l.jobId) ?? 0 : 0) : null, budget: budgets?.ready && l.jobId ? budgets.byJob.get(l.jobId) ?? null : null }))
  const statuses = await loadAgreementStatuses(admin, orgId, filter.customerId || undefined).catch((e) => {
    console.error('[developments] agreements failed', e)
    return new Map()
  })
  if (ownBuilders) for (const key of Array.from(statuses.keys())) if (!ownBuilders.some((id) => key.startsWith(id))) statuses.delete(key)
  const { stuckDays } = await loadJobCatchUpSettings(admin, orgId)
  const subIds = Array.from(new Set(Array.from(facts.values()).flatMap((f) => [...f.crews.map((c) => c.assigned_sub_id), ...(f.mowingToday ?? []).map((v) => v.assigned_sub_id)].filter((x): x is string => !!x))))
  const subs = await inChunks<{ id: string; company_name: string | null }>(subIds, (ids) => db.from('sub_contractors').select('id, company_name').in('id', ids))
  const subName = new Map(subs.map((x) => [x.id, x.company_name]))
  const tradeName = new Map(trades.map((t) => [t.slug, t.label]))
  const landing = buildLanding(
    filled.map((l) => ({ propertyId: l.propertyId, customerId: l.customerId, customerName: l.customerName, community: l.community, lot: l.lot, address: l.address, facts: facts.get(l.propertyId) ?? { jobs: [], crews: [], mowing: false } })),
    { today, stuckDays, tradeLabel: (slug) => tradeName.get(slug) ?? slug, crewName: (id) => subName.get(id) ?? null, toDay: (at) => ymdInZone(new Date(at), tz) }
  )
  // Owners and admins: the development price-list picker. A failed read hides the picker (the lots still price by the one rule).
  const priceLists = caps.canSetPriceList
    ? await Promise.all([loadPriceLists(admin, orgId, { includeRetired: true }), loadDevelopmentPriceLists(admin, orgId, filter.customerId || undefined)])
        .then(([lists, dev]) => ({
          ready: dev.ready,
          options: lists.map((l) => ({ id: l.id, name: l.name, retired: !!l.retired_at })),
          byKey: Object.fromEntries(dev.byKey),
          customerList: Object.fromEntries(customers.map((c) => [c.id, (c as { pricebook_id?: string | null }).pricebook_id ?? null])),
        }))
        .catch((e) => {
          console.error('[developments] price lists failed', e)
          return null
        })
    : null
  return { priceLists, trades, lots: filled, landing, total, truncated, partialKey: truncated && properties.length ? developmentKey(properties[properties.length - 1].community) : null, agreements: Object.fromEntries(statuses), canSendAgreement: caps.canSendAgreement === true, canEditPo: caps.canEditPo === true, withMoney: caps.withMoney === true, canMakeJobs: caps.canMakeJobs === true, canSchedule: caps.canSchedule === true, budget: budgets?.ready ? { canEdit: caps.canEditBudget === true } : null }
}
