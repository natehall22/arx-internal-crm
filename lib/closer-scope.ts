/**
 * Closers see only their OWN records (owner decision 2026-12-22, Nathan). Server only.
 *
 * Who: `isOwnRecordsOnly` (lib/threads/visibility.ts) for a ThreadViewer, `isCloserScoped` (lib/deal-scope.ts) for a raw profile: rep /
 * sales_rep / closer, never an owner or super admin. A job-board grant does not widen it. Every company: closers were already limited to
 * their own deals everywhere (canOpenDeal, deal_scope_ids); this closes the job and customer doors the same way (no company switch: a
 * switch could only ever OPEN data, so leaving it out is the safer side).
 *
 * The rule (ONE predicate each, every list and gate asks through the functions below):
 *   - a deal is theirs when `ownsDeal` (owner, setter, assigned rep, the lead's closer, closer / canvasser on one of its appointments:
 *     `dealRefsFor`, the database's deal_scope_ids people plus canvassers);
 *   - a job is theirs when they are its salesperson, its project's owner, or its deal is theirs (`ownsJob`);
 *   - a customer is theirs when one of its deals or jobs is theirs.
 * Anything else on a customer of theirs is "exists only" (`otherWorkOn`): a label and "another rep", never an id, amount, status or file.
 * Every read is company-scoped (orgDb). A failed read hides (fails closed).
 */
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf, filterJobsToScope } from '@/lib/category-scope'
import { isCloserScoped } from '@/lib/deal-scope'
import { chunks } from '@/lib/id-chunks'
import { loadOrgTrades, tradeLabel, type OrgTrade } from '@/lib/org-trades'
import { isMissingColumn } from '@/lib/supabase/errors'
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

/**
 * Keep only the closer's own service visits (a plan row passes as `{ id, customer_id, service_plan_id: id }`): assigned to them (their own
 * checkup), sold by them or on a deal that is now theirs, or on their own customer. A plan ANOTHER rep sold is that rep's work: hidden, like another rep's job. Not
 * scoped = the same array. Throws when the plans cannot be read (callers fail closed).
 */
export async function filterVisitsToOwn<T extends { customer_id: string | null; assigned_user_id?: string | null; service_plan_id?: string | null }>(admin: SupabaseClient, who: OwnScope, rows: readonly T[]): Promise<T[]> {
  if (!who.scoped) return rows as T[]
  if (!who.userId || rows.length === 0) return []
  const seller = new Map<string, string | null>()
  const approval = new Map<string, WorkLink>()
  for (const part of chunks(Array.from(new Set(rows.map((r) => r.service_plan_id).filter((x): x is string => !!x))))) {
    const { data, error } = await orgDb(admin, who.orgId).from('service_plans').select('id, sold_by_user_id, quote_approval_id').in('id', part)
    if (error) {
      if (isMissingColumn(error, 'sold_by_user_id')) break // before that migration no plan names a seller
      throw new Error(`own-records: plans: ${error.message}`)
    }
    for (const p of (data ?? []) as Array<{ id: string; sold_by_user_id: string | null; quote_approval_id: string | null }>) {
      seller.set(p.id, p.sold_by_user_id ?? null)
      if (p.quote_approval_id && p.sold_by_user_id && p.sold_by_user_id !== who.userId) approval.set(p.id, { kind: 'quote_approval', id: p.quote_approval_id })
    }
  }
  // The seller is stamped at the sale: a plan sold on a deal that is NOW theirs (taken over from another rep) is theirs too.
  const dealOwner = approval.size ? await ownerOfLinks(admin, who, Array.from(approval.values())) : new Map<string, LinkOwner>()
  const tookOver = (planId: string) => { const l = approval.get(planId); return !!l && dealOwner.get(linkKey(l)) === 'own' }
  const customers = (await closerCustomerIds(admin, who, Array.from(new Set(rows.map((r) => r.customer_id).filter((x): x is string => !!x))))) ?? new Set<string>()
  return rows.filter((r) => {
    if (r.assigned_user_id === who.userId) return true
    const soldBy = r.service_plan_id ? seller.get(r.service_plan_id) ?? null : null
    return soldBy ? soldBy === who.userId || tookOver(r.service_plan_id as string) : !!r.customer_id && customers.has(r.customer_id)
  })
}

/**
 * Keep only the closer's own work orders: assigned to them; else by the job, else the project (each by the job / deal rule: another rep's
 * is hidden even on a customer of theirs), else as a visit (`filterVisitsToOwn`), and one tied to nothing at all only if they made it.
 * Throws on a read error (callers fail closed).
 */
export async function filterWorkOrdersToOwn<T extends { id: string; job_id: string | null; project_id?: string | null; customer_id: string | null; assigned_user_id?: string | null; service_plan_id?: string | null; created_by?: string | null }>(admin: SupabaseClient, who: OwnScope, rows: readonly T[]): Promise<T[]> {
  if (!who.scoped) return rows as T[]
  if (!who.userId || rows.length === 0) return []
  const linkOf = (r: T): WorkLink | null => (r.job_id ? { kind: 'job', id: r.job_id } : r.project_id ? { kind: 'project', id: r.project_id } : null)
  const owners = await ownerOfLinks(admin, who, rows.map(linkOf).filter((l): l is WorkLink => !!l))
  const loose = rows.filter((r) => !linkOf(r))
  const visits = new Set((await filterVisitsToOwn(admin, who, loose)).map((r) => r.id))
  return rows.filter((r) => {
    if (r.assigned_user_id === who.userId) return true
    const l = linkOf(r)
    if (l) return owners.get(linkKey(l)) === 'own'
    return visits.has(r.id) || (!r.customer_id && !r.service_plan_id && r.created_by === who.userId)
  })
}

/** Customers that might be the person's (narrowing only; `ownsCustomer` decides). Throws on a read error. */
async function candidateCustomerIds(admin: SupabaseClient, who: OwnScope): Promise<string[]> {
  const db = orgDb(admin, who.orgId)
  const me = who.userId
  if (!me) return []
  // Each read in pages: one read stops at 1,000, and a busy closer's older customers dropped out of their own list.
  const every = (read: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) =>
    fetchSupabaseAllPages<unknown>(read).then((data) => ({ data, error: null }), (error: Error) => ({ data: null, error }))
  const [opps, appts, jobs, projects, leads] = await Promise.all([
    every((a, b) => db.from('opportunities').select('customer_id').or(`owner_user_id.eq.${me},setter_user_id.eq.${me},assigned_user_id.eq.${me}`).not('customer_id', 'is', null).order('id').range(a, b)),
    every((a, b) => db.from('scheduled_appointments').select('opportunity_id').or(`closer_user_id.eq.${me},canvasser_user_id.eq.${me}`).not('opportunity_id', 'is', null).order('id').range(a, b)),
    every((a, b) => db.from('production_jobs').select('customer_id').eq('salesperson_id', me).not('customer_id', 'is', null).order('id').range(a, b)),
    every((a, b) => db.from('projects').select('customer_id').eq('owner_user_id', me).not('customer_id', 'is', null).order('id').range(a, b)),
    every((a, b) => db.from('leads').select('id').eq('closer_user_id', me).order('id').range(a, b)),
  ])
  for (const r of [opps, appts, jobs, projects, leads]) if (r.error) throw new Error(`own-records: candidates: ${r.error.message}`)
  const out = new Set<string>()
  for (const r of [opps, jobs, projects]) for (const row of (r.data ?? []) as Array<{ customer_id: string | null }>) if (row.customer_id) out.add(row.customer_id)
  const apptDeals = Array.from(new Set(((appts.data ?? []) as Array<{ opportunity_id: string | null }>).map((a) => a.opportunity_id).filter((x): x is string => !!x)))
  for (const part of chunks(apptDeals)) {
    const { data, error } = await db.from('opportunities').select('customer_id').in('id', part)
    if (error) throw new Error(`own-records: appointment deals: ${error.message}`)
    for (const row of (data ?? []) as Array<{ customer_id: string | null }>) if (row.customer_id) out.add(row.customer_id)
  }
  for (const part of chunks(((leads.data ?? []) as Array<{ id: string }>).map((l) => l.id))) {
    const { data, error } = await db.from('opportunities').select('customer_id').in('lead_id', part)
    if (error) throw new Error(`own-records: lead deals: ${error.message}`)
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

// ---------------------------------------------------------------------------------------------------------------------------------
// Things filed on a CUSTOMER that belong to one piece of work (a document tied to a contract, a text about a job). For a closer they
// follow that work: theirs = shown; another rep's = hidden. Untied things stay (they are the customer's, not a rep's), except a signed
// agreement with no link at all (an imported one) when another rep also has work on the customer: it cannot be told apart, so hidden.
// ---------------------------------------------------------------------------------------------------------------------------------

export type WorkLinkKind = 'deal' | 'project' | 'job' | 'contract' | 'change_order' | 'quote_approval' | 'activity' | 'proposal' | 'invoice'
export type WorkLink = { kind: WorkLinkKind; id: string }
/** own = the person's work; other = someone else's (or a link that cannot be read: fails closed); none = tied to no work. */
export type LinkOwner = 'own' | 'other' | 'none'

const linkKey = (l: WorkLink) => `${l.kind}:${l.id}`

type Base = { deal?: string | null; project?: string | null; job?: string | null }

/** How each link resolves to a deal / project / job. Throws on a read error. */
async function baseOfLinks(admin: SupabaseClient, orgId: string, links: WorkLink[]): Promise<Map<string, Base | null>> {
  const db = orgDb(admin, orgId)
  const out = new Map<string, Base | null>()
  const read: Record<Exclude<WorkLinkKind, 'deal' | 'project' | 'job'>, { table: string; cols: string; base: (r: Record<string, string | null>) => Base }> = {
    contract: { table: 'contracts', cols: 'id, project_id', base: (r) => ({ project: r.project_id }) },
    change_order: { table: 'job_change_orders', cols: 'id, job_id, project_id', base: (r) => ({ job: r.job_id, project: r.project_id }) },
    quote_approval: { table: 'quote_approvals', cols: 'id, job_id, opportunity_id', base: (r) => ({ job: r.job_id, deal: r.opportunity_id }) },
    activity: { table: 'activities', cols: 'id, opportunity_id, project_id', base: (r) => ({ deal: r.opportunity_id, project: r.project_id }) },
    proposal: { table: 'proposals', cols: 'id, opportunity_id, project_id', base: (r) => ({ deal: r.opportunity_id, project: r.project_id }) },
    invoice: { table: 'job_invoices', cols: 'id, job_id', base: (r) => ({ job: r.job_id }) },
  }
  for (const l of links) {
    if (l.kind === 'deal') out.set(linkKey(l), { deal: l.id })
    else if (l.kind === 'project') out.set(linkKey(l), { project: l.id })
    else if (l.kind === 'job') out.set(linkKey(l), { job: l.id })
  }
  for (const kind of Object.keys(read) as Array<keyof typeof read>) {
    const ids = Array.from(new Set(links.filter((l) => l.kind === kind).map((l) => l.id)))
    const spec = read[kind]
    for (const part of chunks(ids)) {
      const { data, error } = await db.from(spec.table).select(spec.cols).in('id', part)
      if (error) throw new Error(`own-records: ${kind}: ${error.message}`)
      for (const r of (data ?? []) as Array<Record<string, string | null>>) out.set(`${kind}:${r.id}`, spec.base(r))
    }
    // A link whose row is gone resolves to nothing readable: null (treated as someone else's).
    for (const id of ids) if (!out.has(`${kind}:${id}`)) out.set(`${kind}:${id}`, null)
  }
  return out
}

/** Who owns each link (keyed `kind:id`). Not scoped = every link 'own'. Throws on a read error (callers fail closed). */
export async function ownerOfLinks(admin: SupabaseClient, who: OwnScope, links: readonly WorkLink[]): Promise<Map<string, LinkOwner>> {
  const out = new Map<string, LinkOwner>()
  if (!who.scoped) {
    for (const l of links) out.set(linkKey(l), 'own')
    return out
  }
  const bases = await baseOfLinks(admin, who.orgId, [...links])
  const vals = Array.from(bases.values()).filter((b): b is Base => !!b)
  const jobIds = vals.map((b) => b.job).filter((x): x is string => !!x)
  const projectIds = new Set(vals.filter((b) => !b.job && b.project).map((b) => b.project as string))
  const jobFacts = new Map((await factsForJobs(admin, who.orgId, await readJobs(admin, who.orgId, 'id', jobIds))).map((j) => [j.id, j]))
  const projects = new Map<string, { owner_user_id: string | null; opportunity_id: string | null }>()
  for (const part of chunks(Array.from(projectIds))) {
    const { data, error } = await orgDb(admin, who.orgId).from('projects').select('id, owner_user_id, opportunity_id').in('id', part)
    if (error) throw new Error(`own-records: projects: ${error.message}`)
    for (const p of (data ?? []) as Array<{ id: string; owner_user_id: string | null; opportunity_id: string | null }>) projects.set(p.id, p)
  }
  const dealIds = [...vals.filter((b) => !b.job && !b.project && b.deal).map((b) => b.deal as string), ...Array.from(projects.values()).map((p) => p.opportunity_id).filter((x): x is string => !!x)]
  const refs = await dealRefsMap(admin, who.orgId, Array.from(new Set(dealIds)))
  const ownDeal = (id: string | null | undefined) => !!id && ownsDeal({ userId: who.userId }, refs.get(id) ?? null)
  bases.forEach((b, key) => {
    if (!b) return void out.set(key, 'other')
    if (b.job) {
      const j = jobFacts.get(b.job)
      return void out.set(key, j && ownsJob(who.userId, j.facts) ? 'own' : 'other')
    }
    if (b.project) {
      const p = projects.get(b.project)
      return void out.set(key, p && (p.owner_user_id === who.userId || ownDeal(p.opportunity_id)) ? 'own' : 'other')
    }
    if (b.deal) return void out.set(key, ownDeal(b.deal) ? 'own' : 'other')
    out.set(key, 'none')
  })
  return out
}

/**
 * THE one-line gate for a deal / project id from a URL or body: true = answer "not found". Only a closer (rep / sales_rep / closer, never an
 * owner) can be refused; everyone else costs no query. A failed read hides it (fails closed). Asked by `dealHiddenFrom` and
 * `projectHiddenFrom` (lib/category-scope.ts), so every route behind those two has it.
 */
export async function workHiddenFromOwnScope(admin: SupabaseClient, who: OwnScope, link: WorkLink): Promise<boolean> {
  if (!who.scoped) return false
  if (!who.userId) return true
  try {
    return (await ownerOfLinks(admin, who, [link])).get(linkKey(link)) !== 'own'
  } catch (e) {
    console.error('[closer-scope] record gate failed closed', e)
    return true
  }
}

/** Does anyone else have work (a live job or a deal) on this customer? Throws on a read error. */
async function othersWorkOnCustomer(admin: SupabaseClient, who: OwnScope, customerId: string): Promise<boolean> {
  const f = (await factsForCustomers(admin, who.orgId, [customerId])).get(customerId)
  if (!f) return false
  return f.deals.some((d) => !ownsDeal({ userId: who.userId }, d.ref)) || f.jobs.some((j) => j.status !== 'cancelled' && !ownsJob(who.userId, j.facts))
}

export type CustomerDocLink = { id: string; linked_record_type?: string | null; linked_record_id?: string | null; category?: string | null; document_role?: string | null; import_source?: string | null }

/** A customer document's work link (contract / change order / quote approval), or null when it is tied to none. */
function docLink(d: CustomerDocLink): WorkLink | null {
  const kind = d.linked_record_type
  if (!d.linked_record_id || (kind !== 'contract' && kind !== 'change_order' && kind !== 'quote_approval')) return null
  return { kind, id: d.linked_record_id }
}

/** A signed agreement (imported or filed), which carries prices: only shown untied when nobody else has work on the customer. */
function isAgreementDoc(d: CustomerDocLink): boolean {
  return d.category === 'contract' || d.document_role === 'signed_executed' || !!d.import_source
}

/**
 * Which of a customer's documents the person may see. Not scoped = all. Tied to their work = shown; tied to another rep's = hidden;
 * untied = shown, except a signed agreement while another rep has work on the customer. A failed read = only untied non-agreement docs.
 */
export async function visibleCustomerDocIds(admin: SupabaseClient, who: OwnScope, customerId: string, docs: readonly CustomerDocLink[]): Promise<Set<string>> {
  if (!who.scoped) return new Set(docs.map((d) => d.id))
  const safe = new Set(docs.filter((d) => !docLink(d) && !isAgreementDoc(d)).map((d) => d.id))
  try {
    const links = docs.map(docLink).filter((l): l is WorkLink => !!l)
    const [owners, othersHere] = await Promise.all([ownerOfLinks(admin, who, links), docs.some((d) => !docLink(d) && isAgreementDoc(d)) ? othersWorkOnCustomer(admin, who, customerId) : Promise.resolve(false)])
    const out = new Set<string>()
    for (const d of docs) {
      const l = docLink(d)
      const owner = l ? owners.get(linkKey(l)) ?? 'other' : 'none'
      if (owner === 'own' || (owner === 'none' && (!isAgreementDoc(d) || !othersHere))) out.add(d.id)
    }
    return out
  } catch (e) {
    console.error('[closer-scope] document read failed closed', e)
    return safe
  }
}

/** A text's work link: `customer_messages.refs` (jobId / proposalId / invoiceId / activityId) or `sms_inbound.activity_id`. */
export function textLink(refs: Record<string, unknown> | null | undefined, activityId?: string | null): WorkLink | null {
  const r = refs ?? {}
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
  if (str(r.jobId)) return { kind: 'job', id: str(r.jobId)! }
  if (str(r.invoiceId)) return { kind: 'invoice', id: str(r.invoiceId)! }
  if (str(r.proposalId)) return { kind: 'proposal', id: str(r.proposalId)! }
  const act = str(r.activityId) ?? str(activityId)
  return act ? { kind: 'activity', id: act } : null
}

/**
 * Which texts (by row id) the person may see: on their own work or tied to none. Not scoped = all. A failed read = only untied ones.
 */
export async function visibleTextIds(admin: SupabaseClient, who: OwnScope, rows: ReadonlyArray<{ id: string; link: WorkLink | null }>): Promise<Set<string>> {
  if (!who.scoped) return new Set(rows.map((r) => r.id))
  try {
    const owners = await ownerOfLinks(admin, who, rows.map((r) => r.link).filter((l): l is WorkLink => !!l))
    return new Set(rows.filter((r) => !r.link || owners.get(linkKey(r.link)) === 'own').map((r) => r.id))
  } catch (e) {
    console.error('[closer-scope] text read failed closed', e)
    return new Set(rows.filter((r) => !r.link).map((r) => r.id))
  }
}
