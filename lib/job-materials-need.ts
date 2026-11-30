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
 * Sold-line sources: the job's proposal / quote lines. Signed change orders and lot work carry no price book lines in this
 * system (a change order is a description and an amount; a lot job is trades only), so they add nothing here.
 *
 * Batched: a fixed number of queries whatever the job count (policy + at most proposals, lines, items, orders). A failed read
 * answers "every job has the step" (what the app did before), never "nothing needs ordering" - a hidden nag is worse than a
 * shown one - and logs.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  jobNeedsMaterialsFromFacts,
  MATERIALS_NEED_ALWAYS,
  MATERIALS_NEED_OFF,
  type MaterialsNeed,
  type MaterialsPolicy,
} from '@/lib/job-materials-state'
import { loadOrgProfile } from '@/lib/org-profile'
import { IN_CHUNK } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'
import { isMissingColumn } from '@/lib/supabase/errors'

/** The columns a caller must have on the job rows it hands in (extra columns are ignored). */
export type MaterialsNeedJob = { id: string } & Record<string, unknown>

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

type Err = { code?: string; message?: string } | null

function chunks<T>(list: T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += IN_CHUNK) out.push(list.slice(i, i + IN_CHUNK))
  return out
}

/** Company answer: off / roofing / per job. One switch read and one profile read. */
async function readMaterialsPolicy(admin: SupabaseClient, orgId: string): Promise<MaterialsPolicy> {
  const { isOrgFeatureOn } = await import('@/lib/org-features-server')
  if (!(await isOrgFeatureOn(orgId, 'materialOrdering'))) return 'off'
  const profile = await loadOrgProfile(admin, orgId)
  return profile.id === 'roofing' ? 'always' : 'per_job'
}

/** Price book items (by id) that are ticked "Needs ordering". The column missing (migration pending) = none flagged. */
async function flaggedItemIds(admin: SupabaseClient, orgId: string, itemIds: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  for (const chunk of chunks(itemIds)) {
    const { data, error } = await orgDb(admin, orgId).from('pricebook_items').select('id, needs_ordering').in('id', chunk)
    if (error) {
      if (isMissingColumn(error as Err, 'needs_ordering')) return new Set()
      throw error
    }
    for (const r of (data ?? []) as Array<{ id: string; needs_ordering: boolean | null }>) if (r.needs_ordering === true) out.add(r.id)
  }
  return out
}

/** Jobs (of these ids) that have at least one live general purchase order. The table / column missing = none. */
/** Jobs whose lot work list (lot_work_lines, a builder's lot) has a live line on a flagged price-book item. The table may not exist yet = none. */
async function jobsWithFlaggedLotLines(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Set<string>> {
  const rows: Array<{ job_id: string; item_id: string }> = []
  for (const chunk of chunks(jobIds)) {
    const { data, error } = await orgDb(admin, orgId).from('lot_work_lines').select('job_id, item_id').in('job_id', chunk).is('removed_at', null).not('item_id', 'is', null)
    if (error) {
      if ((error as Err)?.code === '42P01' || /lot_work_lines/.test(String((error as Err)?.message ?? ''))) return new Set()
      throw error
    }
    rows.push(...((data ?? []) as Array<{ job_id: string; item_id: string }>))
  }
  if (rows.length === 0) return new Set()
  const flagged = await flaggedItemIds(admin, orgId, Array.from(new Set(rows.map((r) => r.item_id))))
  return new Set(rows.filter((r) => flagged.has(r.item_id)).map((r) => r.job_id))
}
async function jobsWithPurchaseOrders(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  for (const chunk of chunks(jobIds)) {
    const { data, error } = await orgDb(admin, orgId).from('supplier_orders').select('job_id, status').eq('kind', 'general').in('job_id', chunk)
    if (error) {
      if (isMissingColumn(error as Err, 'kind') || (error as Err)?.code === '42P01') return new Set()
      throw error
    }
    for (const r of (data ?? []) as Array<{ job_id: string | null; status: string | null }>) if (r.job_id && r.status !== 'cancelled') out.add(r.job_id)
  }
  return out
}

/** Quote / proposal lines of these proposals that sit on a flagged item: proposal id -> true. */
async function proposalsWithFlaggedLines(admin: SupabaseClient, orgId: string, proposalIds: string[]): Promise<Set<string>> {
  const lines: Array<{ proposal_id: string; pricebook_item_id: string }> = []
  for (const chunk of chunks(proposalIds)) {
    const { data, error } = await orgDb(admin, orgId).from('proposal_line_items').select('proposal_id, pricebook_item_id').not('pricebook_item_id', 'is', null).in('proposal_id', chunk)
    if (error) throw error
    lines.push(...((data ?? []) as typeof lines))
  }
  if (lines.length === 0) return new Set()
  const flagged = await flaggedItemIds(admin, orgId, Array.from(new Set(lines.map((l) => l.pricebook_item_id))))
  if (flagged.size === 0) return new Set()
  return new Set(lines.filter((l) => flagged.has(l.pricebook_item_id)).map((l) => l.proposal_id))
}

/**
 * The proposal behind each job: the explicit link first (`linked_proposal_id` / `accepted_proposal_id`), else the project's most
 * recently accepted proposal - the same precedence as `resolveJobProposalId` (lib/job-sold-scope.ts), in one query.
 */
async function proposalByJob(admin: SupabaseClient, orgId: string, jobs: MaterialsNeedJob[]): Promise<Map<string, string>> {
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
  for (const chunk of chunks(projectIds)) {
    const { data, error } = await orgDb(admin, orgId).from('proposals').select('id, project_id, accepted_at').not('accepted_at', 'is', null).in('project_id', chunk).order('accepted_at', { ascending: false })
    if (error) throw error
    for (const r of (data ?? []) as Array<{ id: string; project_id: string | null }>) if (r.project_id && !byProject.has(r.project_id)) byProject.set(r.project_id, r.id)
  }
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
    console.error('[materials-need] could not read the company setting; every job keeps its materials step', e)
    return MATERIALS_NEED_ALWAYS
  }
  if (policy === 'off') return MATERIALS_NEED_OFF
  if (policy === 'always') return MATERIALS_NEED_ALWAYS
  const ids = Array.from(new Set(jobs.map((j) => j.id).filter(Boolean)))
  if (ids.length === 0) return { policy, jobIds: new Set() }
  try {
    const [byJob, withPo, withLot] = await Promise.all([proposalByJob(admin, orgId, jobs), jobsWithPurchaseOrders(admin, orgId, ids), jobsWithFlaggedLotLines(admin, orgId, ids)])
    const flaggedProposals = await proposalsWithFlaggedLines(admin, orgId, Array.from(new Set(byJob.values())))
    const needs = new Set<string>()
    for (const j of jobs) {
      const proposalId = byJob.get(j.id)
      if (jobNeedsMaterialsFromFacts({ soldFlaggedLine: (!!proposalId && flaggedProposals.has(proposalId)) || withLot.has(j.id), hasPurchaseOrder: withPo.has(j.id), storedStatus: str(j.materials_status) })) needs.add(j.id)
    }
    return { policy, jobIds: needs }
  } catch (e) {
    console.error('[materials-need] could not work out what needs ordering; every job keeps its materials step', e)
    return MATERIALS_NEED_ALWAYS
  }
}

/** Jobs whose id/status only are known: reads the proposal links and stored status itself (one extra query). */
export async function loadMaterialsNeedByIds(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<MaterialsNeed> {
  const policy = await jobMaterialsNeedDeps.policy(admin, orgId).catch(() => 'always' as MaterialsPolicy)
  if (policy !== 'per_job') return policy === 'off' ? MATERIALS_NEED_OFF : MATERIALS_NEED_ALWAYS
  const jobs: MaterialsNeedJob[] = []
  for (const chunk of chunks(Array.from(new Set(jobIds)))) {
    const { data, error } = await orgDb(admin, orgId).from('production_jobs').select('id, project_id, linked_proposal_id, accepted_proposal_id, materials_status').in('id', chunk)
    if (error) {
      console.error('[materials-need] jobs not readable; every job keeps its materials step', error)
      return MATERIALS_NEED_ALWAYS
    }
    jobs.push(...((data ?? []) as MaterialsNeedJob[]))
  }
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
    const { data, error } = await orgDb(admin, orgId)
      .from('proposal_line_items')
      .select('name, quantity, unit, pricebook_item_id, sort_order')
      .eq('proposal_id', proposalId)
      .not('pricebook_item_id', 'is', null)
      .order('sort_order', { ascending: true })
    if (error) return []
    lines.push(...((data ?? []) as SoldLine[]))
  }
  // A builder's lot work list (lot_work_lines): same flag, same suggestion. A missing table adds nothing.
  const { data: lot, error: lotErr } = await orgDb(admin, orgId).from('lot_work_lines').select('description, qty, unit, item_id').eq('job_id', jobId).is('removed_at', null).not('item_id', 'is', null)
  if (!lotErr) lines.push(...((lot ?? []) as Array<{ description: string | null; qty: number | string | null; unit: string | null; item_id: string }>).map((l) => ({ name: l.description, quantity: l.qty, unit: l.unit, pricebook_item_id: l.item_id })))
  if (!lines.length) return []
  const ids = Array.from(new Set(lines.map((l) => l.pricebook_item_id)))
  const items = new Map<string, { cost: number | null }>()
  for (const chunk of chunks(ids)) {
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
