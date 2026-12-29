/**
 * Which jobs have a materials step? Server side of the ONE rule in `lib/job-materials-state.ts` (`MaterialsNeed`).
 *
 * Owner decision (Nathan, 2026-11-30): for a company that is not roofing, whether a job needs materials is decided by what
 * was SOLD - not a company-wide switch and not a per-job yes/no button. A job needs materials when
 *   1. a sold line (the job's accepted / linked quote or proposal) is on a price book item ticked "Needs ordering", or
 *   2. the job already has a purchase order (a general PO that is not cancelled), or
 *   3. it was already marked ordered / received (the record says so; nothing is hidden from a job that has one).
 * Jobs sold before any item was flagged need nothing, and nobody is asked. Roofing keeps the step on every job (`always`),
 * and `materialOrdering` off means no materials anywhere (`off`).
 *
 * Sold-line sources: the job's proposal / quote lines (an unticked optional line was not sold) and its lot work lines. A signed change
 * order has no price book item, so it adds nothing.
 *
 * Batched: a fixed number of queries whatever the job count; every read pages past the 1000-row cap, and the flagged items are read
 * first (none flagged = no line reads at all). A failed read NEVER turns the step on for every job (that floods Today, the morning
 * email and the portal): a leg that cannot be read adds nothing, the stored status and the legs that were read still count, and it logs.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  jobNeedsMaterialsFromFacts,
  MATERIALS_NEED_ALWAYS,
  MATERIALS_NEED_OFF,
  type MaterialsNeed,
  type MaterialsPolicy,
} from '@/lib/job-materials-state'
import { profileHasRoofMaterials } from '@/lib/org-profile'
import { isCountedLine } from '@/lib/quotes/pricing'
import { chunks } from '@/lib/id-chunks'
import { fetchSupabaseAllPages, IN_CHUNK, selectIn } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'
import { isMissingColumn } from '@/lib/supabase/errors'

/** The columns a caller must have on the job rows it hands in (extra columns are ignored). */
export type MaterialsNeedJob = { id: string } & Record<string, unknown>

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

type Err = { code?: string; message?: string } | null

/**
 * Company answer: off / roofing (`always`) / per job. Roofing is the stored profile's roofing materials list (`profileHasRoofMaterials`,
 * the same answer `loadHasRoofMaterials` gives: unreadable = roofing). Both come from the ONE per-request features read
 * (`getOrgFeatureState`), so every roofing company do NO extra read for this.
 */
async function readMaterialsPolicy(_admin: SupabaseClient, orgId: string): Promise<MaterialsPolicy> {
  const { getOrgFeatureState } = await import('@/lib/org-features-server')
  const state = await getOrgFeatureState(orgId)
  if (!state.features.materialOrdering) return 'off'
  return state.profileId == null || profileHasRoofMaterials({ id: state.profileId }) ? 'always' : 'per_job'
}

/** The company's flagged price book items (a short list). The column missing (migration pending) = none flagged. */
async function allFlaggedItemIds(admin: SupabaseClient, orgId: string): Promise<Set<string>> {
  const rows = await pagedRows<{ id: string }>((from, to) => orgDb(admin, orgId).from('pricebook_items').select('id').eq('needs_ordering', true).range(from, to), 'needs_ordering')
  return new Set(rows.map((r) => r.id))
}

/**
 * Every row of `build(chunk)` for each chunk of `ids`, paged past the 1000-row cap of one read (a plain `.in()` read stops there
 * with no error). A missing column / table named by `tolerate` = no rows.
 */
async function pagedIn<T>(ids: string[], build: (chunk: string[], from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>, tolerate?: string): Promise<T[]> {
  return orNone(() => selectIn<T>(ids, (chunk, from, to) => build(chunk, from, to) as never), tolerate)
}

async function pagedRows<T>(run: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>, tolerate?: string): Promise<T[]> {
  return orNone(() => fetchSupabaseAllPages<T>((from, to) => run(from, to) as never), tolerate)
}

async function orNone<T>(read: () => Promise<T[]>, tolerate?: string): Promise<T[]> {
  try {
    return await read()
  } catch (e) {
    if (tolerate && isTolerated(e, tolerate)) return []
    throw e
  }
}

function isTolerated(e: unknown, what: string): boolean {
  const err = e as Err
  return isMissingColumn(err, what) || err?.code === '42P01' || new RegExp(what, 'i').test(String(err?.message ?? '')) && /does not exist|schema cache/i.test(String(err?.message ?? ''))
}

/**
 * Of these purchase orders, the ones to a vendor that SUPPLIES (vendor_type supplier or both): a sub's labor order does not make a
 * job need materials and never marks one ordered. A vendor type that cannot be read counts as a supplier (the order was placed).
 */
export async function supplierPoVendorIds(admin: SupabaseClient, orgId: string, vendorIds: string[]): Promise<Set<string>> {
  const ids = Array.from(new Set(vendorIds.filter(Boolean)))
  const out = new Set<string>(ids)
  if (ids.length === 0) return out
  for (const chunk of chunks(ids, IN_CHUNK)) {
    const { data, error } = await orgDb(admin, orgId).from('vendors').select('id, vendor_type').in('id', chunk)
    if (error) return out
    for (const r of (data ?? []) as Array<{ id: string; vendor_type: string | null }>) if (r.vendor_type === 'sub') out.delete(r.id)
  }
  return out
}

/**
 * Is there an `auto_kind` column on lot_work_lines (migration 202612030010)? An automatic small-order charge is a money line, never a
 * material: readers keyed on item_id leave those rows out. Not applied yet = no such rows exist, so nothing needs leaving out.
 */
async function lotAutoColumnReady(admin: SupabaseClient): Promise<boolean> {
  // org-scope-ok: column probe only — limit(0) reads no rows of any company
  const { error } = await admin.from('lot_work_lines').select('auto_kind').limit(0)
  return !error
}

/** Jobs whose lot work list (lot_work_lines) has a live line on a flagged price-book item. The table missing = none. */
async function jobsWithFlaggedLotLines(admin: SupabaseClient, orgId: string, jobIds: string[], flagged: Set<string>): Promise<Set<string>> {
  const byItem = flagged.size <= ITEM_FILTER_MAX
  const flaggedList = Array.from(flagged)
  const skipAuto = await lotAutoColumnReady(admin)
  const rows = await pagedIn<{ job_id: string; item_id: string | null }>(jobIds, (chunk, from, to) => {
    const base = orgDb(admin, orgId).from('lot_work_lines').select('job_id, item_id').in('job_id', chunk).is('removed_at', null)
    const q = skipAuto ? base.is('auto_kind', null) : base
    return (byItem ? q.in('item_id', flaggedList) : q.not('item_id', 'is', null)).order('id').range(from, to)
  }, 'lot_work_lines')
  return new Set(rows.filter((r) => r.item_id != null && flagged.has(r.item_id)).map((r) => r.job_id))
}

/** Jobs (of these ids) with at least one live general purchase order to a supplier. The table / column missing = none. */
async function jobsWithPurchaseOrders(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Set<string>> {
  const rows = await pagedIn<{ job_id: string | null; status: string | null; vendor_id: string | null }>(jobIds, (chunk, from, to) =>
    orgDb(admin, orgId).from('supplier_orders').select('job_id, status, vendor_id').eq('kind', 'general').in('job_id', chunk).order('id').range(from, to), 'kind')
  const live = rows.filter((r) => r.job_id && r.status !== 'cancelled')
  const suppliers = await supplierPoVendorIds(admin, orgId, live.map((r) => String(r.vendor_id ?? '')))
  const out = new Set<string>()
  for (const r of live) if (!r.vendor_id || suppliers.has(String(r.vendor_id))) out.add(r.job_id as string)
  return out
}

/** Up to this many flagged items are sent as a filter beside the id chunk; more would make the request URL too long, so they are matched in memory. */
const ITEM_FILTER_MAX = 50

type ProposalLine = { proposal_id: string; pricebook_item_id: string; name?: string | null; quantity?: number | string | null; unit?: string | null; sort_order?: number | null; is_optional?: boolean | null; optional_default_on?: boolean | null }

/** Counted quote lines on flagged items for these proposals (an unticked optional line was not sold). Optional columns missing = every line counts. */
async function flaggedProposalLines(admin: SupabaseClient, orgId: string, proposalIds: string[], flagged: Set<string>, columns: string): Promise<ProposalLine[]> {
  const byItem = flagged.size <= ITEM_FILTER_MAX
  const flaggedList = Array.from(flagged)
  const read = (cols: string) => pagedIn<ProposalLine>(proposalIds, (chunk, from, to) => {
    const q = orgDb(admin, orgId).from('proposal_line_items').select(cols).in('proposal_id', chunk)
    return (byItem ? q.in('pricebook_item_id', flaggedList) : q.not('pricebook_item_id', 'is', null)).order('id').range(from, to)
  })
  let rows: ProposalLine[]
  try {
    rows = await read(`${columns}, is_optional, optional_default_on`)
  } catch (e) {
    if (!isMissingColumn(e as Err, 'is_optional') && !isMissingColumn(e as Err, 'optional_default_on')) throw e
    rows = await read(columns)
  }
  return rows.filter((l) => flagged.has(l.pricebook_item_id) && isCountedLine(l))
}

/**
 * The proposal behind each job: the explicit link first (`linked_proposal_id` / `accepted_proposal_id`), else the project's most
 * recently accepted proposal - the same precedence as `resolveJobProposalId` (lib/job-sold-scope.ts), in one query.
 */
export async function proposalByJob(admin: SupabaseClient, orgId: string, jobs: MaterialsNeedJob[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const needProject: MaterialsNeedJob[] = []
  for (const j of jobs) {
    const explicit = str(j.linked_proposal_id) || str(j.accepted_proposal_id)
    if (explicit) out.set(j.id, explicit)
    else if (str(j.project_id)) needProject.push(j)
  }
  const projectIds = Array.from(new Set(needProject.map((j) => str(j.project_id) as string)))
  if (projectIds.length === 0) return out
  const byProject = new Map<string, string>()
  const accepted = await pagedIn<{ id: string; project_id: string | null }>(projectIds, (chunk, from, to) =>
    orgDb(admin, orgId).from('proposals').select('id, project_id, accepted_at').not('accepted_at', 'is', null).in('project_id', chunk).order('accepted_at', { ascending: false }).order('id').range(from, to))
  for (const r of accepted) if (r.project_id && !byProject.has(r.project_id)) byProject.set(r.project_id, r.id)
  for (const j of needProject) {
    const p = byProject.get(str(j.project_id) as string)
    if (p) out.set(j.id, p)
  }
  return out
}

/** What the loader needs from outside: lets tests swap the read. */
export const jobMaterialsNeedDeps = { policy: readMaterialsPolicy }

/** The company answer every reader asks first (see {@link readMaterialsPolicy}). */
export function loadMaterialsPolicy(admin: SupabaseClient, orgId: string): Promise<MaterialsPolicy> {
  return jobMaterialsNeedDeps.policy(admin, orgId)
}

/**
 * The materials answer for a batch of jobs. `always` / `off` read nothing per job. `per_job` reads proposals, their lines, the
 * flagged items and the jobs' purchase orders - once for the whole batch.
 */
export async function loadMaterialsNeed(admin: SupabaseClient, orgId: string, jobs: MaterialsNeedJob[]): Promise<MaterialsNeed> {
  let policy: MaterialsPolicy
  try {
    policy = await jobMaterialsNeedDeps.policy(admin, orgId)
  } catch (e) {
    // The company itself could not be read (in practice getOrgFeatureState never throws: a failed read returns every module off, so
    // this is the import failing). Never "every job": that floods Today, the morning email and the customer portal. Keep only the
    // jobs whose own record already says materials are in motion (the stored facts).
    console.error('[materials-need] could not read the company setting; using stored materials status only', e)
    return storedFactsOnly(jobs)
  }
  if (policy === 'off') return MATERIALS_NEED_OFF
  if (policy === 'always') return MATERIALS_NEED_ALWAYS
  const ids = Array.from(new Set(jobs.map((j) => j.id).filter(Boolean)))
  if (ids.length === 0) return { policy, jobIds: new Set() }
  // Each leg is read on its own: a leg that fails adds nothing (and is logged), the legs that were read still count, and the stored
  // status is always known. A failure never turns the step ON for every job.
  const leg = async <T>(name: string, fallback: T, run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (e) {
      console.error(`[materials-need] ${name} could not be read; counting only what was read`, e)
      return fallback
    }
  }
  const [withPo, flagged] = await Promise.all([
    leg('purchase orders', new Set<string>(), () => jobsWithPurchaseOrders(admin, orgId, ids)),
    leg('flagged price book items', new Set<string>(), () => allFlaggedItemIds(admin, orgId)),
  ])
  let soldProposals = new Set<string>()
  let withLot = new Set<string>()
  let byJob = new Map<string, string>()
  if (flagged.size > 0) {
    byJob = await leg('job proposals', new Map<string, string>(), () => proposalByJob(admin, orgId, jobs))
    const proposalIds = Array.from(new Set(byJob.values()))
    soldProposals = await leg('quote lines', new Set<string>(), async () => new Set((await flaggedProposalLines(admin, orgId, proposalIds, flagged, 'proposal_id, pricebook_item_id')).map((l) => l.proposal_id)))
    withLot = await leg('lot work lines', new Set<string>(), () => jobsWithFlaggedLotLines(admin, orgId, ids, flagged))
  }
  const needs = new Set<string>()
  for (const j of jobs) {
    const proposalId = byJob.get(j.id)
    if (jobNeedsMaterialsFromFacts({ soldFlaggedLine: (!!proposalId && soldProposals.has(proposalId)) || withLot.has(j.id), hasPurchaseOrder: withPo.has(j.id), storedStatus: str(j.materials_status) })) needs.add(j.id)
  }
  return { policy, jobIds: needs }
}

/** A failed company read: only jobs whose stored materials status is past not-ordered keep the step. */
function storedFactsOnly(jobs: MaterialsNeedJob[]): MaterialsNeed {
  const jobIds = new Set<string>()
  for (const j of jobs) { const st = str(j.materials_status); if (st && st !== 'not_ordered') jobIds.add(j.id) }
  return { policy: 'per_job', jobIds }
}

/** Jobs whose id/status only are known: reads the proposal links and stored status itself (one extra query). */
export async function loadMaterialsNeedByIds(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<MaterialsNeed> {
  const policy = await jobMaterialsNeedDeps.policy(admin, orgId).catch((e) => { console.error('[materials-need] company setting not readable', e); return null })
  if (policy !== null && policy !== 'per_job') return policy === 'off' ? MATERIALS_NEED_OFF : MATERIALS_NEED_ALWAYS
  const jobs: MaterialsNeedJob[] = []
  for (const chunk of chunks(Array.from(new Set(jobIds)), IN_CHUNK)) {
    const { data, error } = await orgDb(admin, orgId).from('production_jobs').select('id, project_id, linked_proposal_id, accepted_proposal_id, materials_status').in('id', chunk)
    if (error) {
      console.error('[materials-need] jobs not readable; no job is shown the materials step', error)
      return { policy: 'per_job', jobIds: new Set() }
    }
    jobs.push(...((data ?? []) as MaterialsNeedJob[]))
  }
  if (policy === null) return storedFactsOnly(jobs) // company unreadable: stored facts only, never every job
  return loadMaterialsNeed(admin, orgId, jobs)
}

/** Sets `needs_materials` on each job row (false = no materials step for it). Roofing / switch off: nothing is added. */
export async function enrichJobsWithMaterialsNeed<T extends MaterialsNeedJob>(admin: SupabaseClient, orgId: string, jobs: T[]): Promise<MaterialsNeed> {
  const need = await loadMaterialsNeed(admin, orgId, jobs)
  if (need.policy === 'per_job') for (const j of jobs) (j as T & { needs_materials?: boolean }).needs_materials = need.jobIds.has(j.id)
  return need
}

/** A sold line that needs ordering, shaped to start a purchase-order line (the PO editor sends it back through `savePoDraft`). */
export type SuggestedPoLine = {
  description: string
  quantity: number
  unit: string | null
  /** Dollars per unit from the price book's cost; null when the person may not see cost or none is on file. */
  unitCost: number | null
  pricebookItemId: string
}

/**
 * The sold lines on this job that sit on a price book item ticked "Needs ordering" - what "Order materials" starts a purchase order
 * from. Nothing for roofing / switch off (they order the old way), and nothing when the column is not there yet.
 * `withCost` = the viewer may see price book costs (`canSeeMoney`); otherwise the cost is left blank for them to type.
 */
export async function loadFlaggedSoldLines(admin: SupabaseClient, orgId: string, jobId: string, opts: { withCost: boolean }): Promise<SuggestedPoLine[]> {
  if ((await jobMaterialsNeedDeps.policy(admin, orgId)) !== 'per_job') return []
  const { data: job } = await orgDb(admin, orgId).from('production_jobs').select('id, project_id, linked_proposal_id, accepted_proposal_id').eq('id', jobId).maybeSingle()
  if (!job) return []
  const proposalId = (await proposalByJob(admin, orgId, [job as MaterialsNeedJob])).get(jobId)
  type SoldLine = { name: string | null; quantity: number | string | null; unit: string | null; pricebook_item_id: string }
  const lines: SoldLine[] = []
  if (proposalId) {
    const flagged = await allFlaggedItemIds(admin, orgId).catch(() => new Set<string>())
    if (flagged.size === 0) return []
    try {
      const rows = await flaggedProposalLines(admin, orgId, [proposalId], flagged, 'proposal_id, name, quantity, unit, pricebook_item_id, sort_order')
      rows.sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
      lines.push(...(rows as SoldLine[]))
    } catch {
      return []
    }
  }
  // A builder's lot work list (lot_work_lines): same flag, same suggestion. A missing table adds nothing.
  const lotBase = orgDb(admin, orgId).from('lot_work_lines').select('description, qty, unit, item_id').eq('job_id', jobId).is('removed_at', null).not('item_id', 'is', null)
  const { data: lot, error: lotErr } = await ((await lotAutoColumnReady(admin)) ? lotBase.is('auto_kind', null) : lotBase)
  if (!lotErr) lines.push(...((lot ?? []) as Array<{ description: string | null; qty: number | string | null; unit: string | null; item_id: string }>).map((l) => ({ name: l.description, quantity: l.qty, unit: l.unit, pricebook_item_id: l.item_id })))
  if (!lines.length) return []
  const ids = Array.from(new Set(lines.map((l) => l.pricebook_item_id)))
  const items = new Map<string, { cost: number | null }>()
  for (const chunk of chunks(ids, IN_CHUNK)) {
    const cols = opts.withCost ? 'id, needs_ordering, cost_price, material_cost' : 'id, needs_ordering'
    const { data, error: e } = await orgDb(admin, orgId).from('pricebook_items').select(cols).in('id', chunk)
    if (e) return [] // the column not there yet (or any read problem): no suggestion; the person types the order
    for (const r of (data ?? []) as Array<{ id: string; needs_ordering: boolean | null; cost_price?: number | string | null; material_cost?: number | string | null }>) {
      if (r.needs_ordering !== true) continue
      const c = Number(r.cost_price ?? r.material_cost ?? NaN)
      items.set(r.id, { cost: opts.withCost && Number.isFinite(c) && c > 0 ? c : null })
    }
  }
  return lines
    .filter((l) => items.has(l.pricebook_item_id))
    .map((l) => ({
      description: l.name || 'Item',
      quantity: Number(l.quantity) > 0 ? Number(l.quantity) : 1,
      unit: l.unit || null,
      unitCost: items.get(l.pricebook_item_id)?.cost ?? null,
      pricebookItemId: l.pricebook_item_id,
    }))
}
