/**
 * Closers see only their OWN records (owner decision 2026-12-22, Nathan). Server only.
 *
 * Who: `isOwnRecordsOnly` (lib/threads/visibility.ts) for a ThreadViewer, `isCloserScoped` (lib/deal-scope.ts) for a raw profile: rep /
 * sales_rep / closer, never an owner or super admin. A job-board grant does not widen it. Every company: closers were already limited to
 * their own deals everywhere (canOpenDeal, deal_scope_ids); this closes the job and customer doors the same way (no company switch: a
 * switch could only ever OPEN data, so leaving it out is the safer side).
 *
 * The rule (ONE predicate each, every list and gate asks through the functions below):
 *   - a deal is theirs when `ownsDeal` (owner, setter, closer / canvasser on one of its appointments);
 *   - a job is theirs when they are its salesperson, its project's owner, or its deal is theirs (`ownsJob`);
 *   - a customer is theirs when one of its deals or jobs is theirs.
 * Anything else on a customer of theirs is "exists only" (`otherWorkOn`): a label and "another rep", never an id, amount, status or file.
 * Every read is company-scoped (orgDb). A failed read hides (fails closed).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf, filterJobsToScope } from '@/lib/category-scope'
import { isCloserScoped } from '@/lib/deal-scope'
import { chunks } from '@/lib/id-chunks'
import { loadOrgTrades, tradeLabel, type OrgTrade } from '@/lib/org-trades'
import { orgDb } from '@/lib/supabase/org-db'
import { dealRefsFor } from '@/lib/threads/get-thread'
import { isOwnRecordsOnly, ownsDeal, type DealRef, type ThreadViewer } from '@/lib/threads/visibility'

/** `scoped` false = no limit (every function answers "all" without a query). */
export type OwnScope = { scoped: boolean; userId: string; orgId: string }

export function ownScopeOfViewer(v: ThreadViewer): OwnScope {
  return { scoped: isOwnRecordsOnly(v), userId: v.userId, orgId: v.orgId }
}

export function ownScopeOfProfile(p: { id?: string | null; org_id: string; role?: string | null; is_super_admin?: boolean | null }): OwnScope {
  return { scoped: isCloserScoped(p), userId: String(p.id ?? ''), orgId: p.org_id }
}

export type JobOwnerFacts = { salesperson_id: string | null; project_owner_user_id: string | null; deal: DealRef }

/** THE job rule (pure). */
export function ownsJob(userId: string, f: JobOwnerFacts): boolean {
  if (!userId) return false
  return f.salesperson_id === userId || f.project_owner_user_id === userId || ownsDeal({ userId }, f.deal)
}

type JobRow = { id: string; customer_id: string | null; project_id: string | null; salesperson_id: string | null; job_type: string | null; status: string | null }
type DealRow = { id: string; customer_id: string | null; project_type: string | null; status: string | null }
type JobFacts = JobRow & { facts: JobOwnerFacts; dealId: string | null }

/** Projects (owner, deal) and deal people for these jobs. Throws on a read error (callers fail closed). */
async function factsForJobs(admin: SupabaseClient, orgId: string, jobs: JobRow[]): Promise<JobFacts[]> {
  const db = orgDb(admin, orgId)
  const projectIds = Array.from(new Set(jobs.map((j) => j.project_id).filter((x): x is string => !!x)))
  const projects = new Map<string, { owner_user_id: string | null; opportunity_id: string | null }>()
  for (const part of chunks(projectIds)) {
    const { data, error } = await db.from('projects').select('id, owner_user_id, opportunity_id').in('id', part)
    if (error) throw new Error(`own-records: projects: ${error.message}`)
    for (const p of (data ?? []) as Array<{ id: string; owner_user_id: string | null; opportunity_id: string | null }>) projects.set(p.id, p)
  }
  const dealIds = Array.from(new Set(Array.from(projects.values()).map((p) => p.opportunity_id).filter((x): x is string => !!x)))
  const refs = await dealRefsMap(admin, orgId, dealIds)
  return jobs.map((j) => {
    const p = j.project_id ? projects.get(j.project_id) : undefined
    const dealId = p?.opportunity_id ?? null
    return { ...j, dealId, facts: { salesperson_id: j.salesperson_id, project_owner_user_id: p?.owner_user_id ?? null, deal: dealId ? refs.get(dealId) ?? null : null } }
  })
}

async function dealRefsMap(admin: SupabaseClient, orgId: string, dealIds: string[]): Promise<Map<string, NonNullable<DealRef>>> {
  const out = new Map<string, NonNullable<DealRef>>()
  for (const part of chunks(dealIds)) (await dealRefsFor(admin, orgId, part)).forEach((v, k) => out.set(k, v))
  return out
}

const JOB_COLS = 'id, customer_id, project_id, salesperson_id, job_type, status'

async function readJobs(admin: SupabaseClient, orgId: string, col: 'id' | 'customer_id', ids: string[]): Promise<JobRow[]> {
  const out: JobRow[] = []
  for (const part of chunks(Array.from(new Set(ids.filter(Boolean))))) {
    const { data, error } = await orgDb(admin, orgId).from('production_jobs').select(JOB_COLS).in(col, part).limit(5000)
    if (error) throw new Error(`own-records: jobs: ${error.message}`)
    out.push(...((data ?? []) as JobRow[]))
  }
  return out
}

/** Which of these jobs are the person's own. Not scoped = all of them, no query. A failed read = none. */
export async function ownJobIds(admin: SupabaseClient, who: OwnScope, jobIds: readonly string[]): Promise<Set<string>> {
  if (!who.scoped) return new Set(jobIds)
  try {
    const facts = await factsForJobs(admin, who.orgId, await readJobs(admin, who.orgId, 'id', [...jobIds]))
    return new Set(facts.filter((j) => ownsJob(who.userId, j.facts)).map((j) => j.id))
  } catch (e) {
    console.error('[closer-scope] job read failed closed', e)
    return new Set()
  }
}

/** One-line job gate: true = answer "not found". */
export async function jobHiddenFromOwnScope(admin: SupabaseClient, who: OwnScope, jobId: string): Promise<boolean> {
  if (!who.scoped) return false
  return !(await ownJobIds(admin, who, [jobId])).has(jobId)
}

/** Keep only the person's own jobs (rows carry `id`). Not scoped = the same array back. */
export async function filterJobsToOwn<T extends { id: string }>(admin: SupabaseClient, who: OwnScope, rows: readonly T[]): Promise<T[]> {
  if (!who.scoped) return rows as T[]
  const own = await ownJobIds(admin, who, rows.map((r) => r.id))
  return rows.filter((r) => own.has(r.id))
}

/**
 * THE job-list filter for a signed-in person: their work categories (filterJobsToScope), then the closers' own-records rule. Everyone
 * else gets the category answer only (no extra query).
 */
export async function filterJobsForPerson<T extends { id: string; customer_id?: string | null }>(
  admin: SupabaseClient,
  profile: { id?: string | null; org_id: string; role?: string | null; is_super_admin?: boolean | null; active?: boolean | null; category_limit?: unknown },
  rows: readonly T[]
): Promise<T[]> {
  const inScope = await filterJobsToScope(admin, profile.org_id, categoryScopeOf(profile), rows)
  return filterJobsToOwn(admin, ownScopeOfProfile(profile), inScope)
}

type CustomerFacts = { deals: Array<DealRow & { ref: DealRef; hasJob: boolean }>; jobs: JobFacts[] }

/** Deals and jobs of these customers, with the people on each. Throws on a read error. */
async function factsForCustomers(admin: SupabaseClient, orgId: string, customerIds: string[]): Promise<Map<string, CustomerFacts>> {
  const db = orgDb(admin, orgId)
  const ids = Array.from(new Set(customerIds.filter(Boolean)))
  const deals: DealRow[] = []
  for (const part of chunks(ids)) {
    const { data, error } = await db.from('opportunities').select('id, customer_id, project_type, status').in('customer_id', part).limit(5000)
    if (error) throw new Error(`own-records: deals: ${error.message}`)
    deals.push(...((data ?? []) as DealRow[]))
  }
  const [refs, jobs] = await Promise.all([dealRefsMap(admin, orgId, deals.map((d) => d.id)), readJobs(admin, orgId, 'customer_id', ids).then((rows) => factsForJobs(admin, orgId, rows))])
  const dealsWithJob = new Set(jobs.map((j) => j.dealId).filter(Boolean))
  const out = new Map<string, CustomerFacts>(ids.map((id) => [id, { deals: [], jobs: [] }]))
  for (const d of deals) if (d.customer_id) out.get(d.customer_id)?.deals.push({ ...d, ref: refs.get(d.id) ?? null, hasJob: dealsWithJob.has(d.id) })
  for (const j of jobs) if (j.customer_id) out.get(j.customer_id)?.jobs.push(j)
  return out
}

function ownsCustomer(userId: string, f: CustomerFacts): boolean {
  return f.deals.some((d) => ownsDeal({ userId }, d.ref)) || f.jobs.some((j) => ownsJob(userId, j.facts))
}

/**
 * The person's own customers. With `customerIds`: the subset of them that are theirs. Without: every customer of theirs (candidates are
 * found by the same people columns, then decided by the same predicate). Not scoped = null (no limit). A failed read = none.
 */
export async function closerCustomerIds(admin: SupabaseClient, who: OwnScope, customerIds?: readonly string[]): Promise<Set<string> | null> {
  if (!who.scoped) return null
  try {
    const ids = customerIds ? [...customerIds] : await candidateCustomerIds(admin, who)
    if (ids.length === 0) return new Set()
    const facts = await factsForCustomers(admin, who.orgId, ids)
    const out = new Set<string>()
    facts.forEach((f, id) => {
      if (ownsCustomer(who.userId, f)) out.add(id)
    })
    return out
  } catch (e) {
    console.error('[closer-scope] customer read failed closed', e)
    return new Set()
  }
}

/** Customers that might be the person's (narrowing only; `ownsCustomer` decides). Throws on a read error. */
async function candidateCustomerIds(admin: SupabaseClient, who: OwnScope): Promise<string[]> {
  const db = orgDb(admin, who.orgId)
  const me = who.userId
  if (!me) return []
  const [opps, appts, jobs, projects] = await Promise.all([
    db.from('opportunities').select('customer_id').or(`owner_user_id.eq.${me},setter_user_id.eq.${me}`).not('customer_id', 'is', null).limit(5000),
    db.from('scheduled_appointments').select('opportunity_id').or(`closer_user_id.eq.${me},canvasser_user_id.eq.${me}`).not('opportunity_id', 'is', null).limit(5000),
    db.from('production_jobs').select('customer_id').eq('salesperson_id', me).not('customer_id', 'is', null).limit(5000),
    db.from('projects').select('customer_id').eq('owner_user_id', me).not('customer_id', 'is', null).limit(5000),
  ])
  for (const r of [opps, appts, jobs, projects]) if (r.error) throw new Error(`own-records: candidates: ${r.error.message}`)
  const out = new Set<string>()
  for (const r of [opps, jobs, projects]) for (const row of (r.data ?? []) as Array<{ customer_id: string | null }>) if (row.customer_id) out.add(row.customer_id)
  const apptDeals = Array.from(new Set(((appts.data ?? []) as Array<{ opportunity_id: string | null }>).map((a) => a.opportunity_id).filter((x): x is string => !!x)))
  for (const part of chunks(apptDeals)) {
    const { data, error } = await db.from('opportunities').select('customer_id').in('id', part)
    if (error) throw new Error(`own-records: appointment deals: ${error.message}`)
    for (const row of (data ?? []) as Array<{ customer_id: string | null }>) if (row.customer_id) out.add(row.customer_id)
  }
  return Array.from(out)
}

/** One piece of another rep's work on a customer: what kind of work, nothing else (no id, amount, status, date or file). */
export type OtherWork = { kind: 'job' | 'deal'; work: string | null }

/** The words a closer sees for other reps' work: "Gutters job · another rep". `jobWord` = the company's word for a job. */
export function otherWorkLines(items: readonly OtherWork[], trades: readonly Pick<OrgTrade, 'slug' | 'label'>[], jobWord = 'Job'): string[] {
  return items.map((w) => `${tradeLabel(w.work, trades)} ${(w.kind === 'job' ? jobWord : 'sale').toLowerCase()} · another rep`)
}

/** Other reps' work on one customer as lines, with the company's trade names. [] when not scoped (no query). */
export async function otherWorkLinesOn(admin: SupabaseClient, who: OwnScope, customerId: string, jobWord = 'Job'): Promise<string[]> {
  if (!who.scoped) return []
  const items = await otherWorkOn(admin, who, customerId)
  if (items.length === 0) return []
  return otherWorkLines(items, await loadOrgTrades(admin, who.orgId).catch(() => []), jobWord)
}

/**
 * Other reps' work on one customer, "exists only": their live jobs, and their won deals that have no job yet. Not scoped = [] (they
 * see the real records). A failed read = [] (shows nothing extra).
 */
export async function otherWorkOn(admin: SupabaseClient, who: OwnScope, customerId: string): Promise<OtherWork[]> {
  if (!who.scoped) return []
  try {
    const f = (await factsForCustomers(admin, who.orgId, [customerId])).get(customerId)
    if (!f) return []
    const jobs = f.jobs.filter((j) => j.status !== 'cancelled' && !ownsJob(who.userId, j.facts)).map((j) => ({ kind: 'job' as const, work: j.job_type }))
    const deals = f.deals.filter((d) => d.status === 'won' && !d.hasJob && !ownsDeal({ userId: who.userId }, d.ref)).map((d) => ({ kind: 'deal' as const, work: d.project_type }))
    return [...jobs, ...deals]
  } catch (e) {
    console.error('[closer-scope] other work read failed', e)
    return []
  }
}
