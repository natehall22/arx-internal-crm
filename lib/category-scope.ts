/**
 * Limit a person to certain work categories (owner decision, Nathan 2026-11-24: "hide other categories everywhere").
 *
 * `users.category_limit text[]` — NULL = no limit (sees everything; every person today). Otherwise a list of category slugs from the
 * company's list (lib/categories.ts), plus the special value {@link NO_CATEGORY} (`__none`) = records with no category ("Not set").
 * An owner / admin / super admin is NEVER limited: their column is ignored. Written only by an owner / admin through
 * PUT /api/admin/users (never by the person; a DB trigger refuses a browser write).
 *
 * ONE rule module. Everything that hides a record from a limited person asks here:
 *   - {@link categoryScopeOf} (pure, from the profile that `requireAuthApi()` already loaded with `select('*')`: no extra query) or
 *     {@link loadCategoryScope} (reads the user row when only an id is known);
 *   - {@link categoryAllowed} the one predicate; {@link applyCategoryScope} the same rule as a filter on a table that HAS a
 *     `category` column (customers, leads);
 *   - the async record checks {@link customerInScope}, {@link dealInScope}, {@link jobInScope}, {@link jobHiddenFrom}; the list filters
 *     {@link filterJobsToScope}, {@link filterByCustomerScope}.
 *
 * What a record's category is (the same answers lib/categories.ts and the reporting views give):
 *   - customer: `customers.category`; blank = Not set.
 *   - job: `effectiveCategory(job.category, customer.category)` (job override, else its customer's).
 *   - deal (opportunity): its customer's category; a deal with no customer yet follows its lead; blank = Not set.
 *   - lead: its own `leads.category` (copied to the customer when the deal is made); blank = Not set.
 *   - visit / service plan / service invoice: follow the customer. A job invoice follows its job.
 * An out-of-scope record is answered EXACTLY like one that does not exist (404 / not in the list) — never a different message.
 *
 * Fail closed: a person with a limit whose category read fails sees nothing (the readers throw or drop the rows), never everything.
 * Until migration 202612010050 is applied there is no column: nobody is limited (the profile has no `category_limit` key).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { CATEGORY_SLUG_RE, effectiveCategory, type Category } from '@/lib/categories'
import { isCloserScoped } from '@/lib/deal-scope'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { isSuperAdmin } from '@/lib/super-admin'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'

/** The special value in `users.category_limit` for records that have no category. */
export const NO_CATEGORY = '__none'

/**
 * `own` = the closers' own-records rule on top of the category limit (owner decision 2026-12-22: a job-board, billing or visit grant never
 * widens what a closer sees). Set ONLY by {@link recordScopeOf}; the job / customer / visit readers below honour it, so a list and an
 * id door handed the same scope answer the same. Lead and deal readers ignore it (deals have their own rule, lib/deal-scope.ts).
 */
export type CategoryScope = ({ limited: false } | { limited: true; allowed: ReadonlySet<string> }) & { own?: { userId: string } }

export const UNLIMITED_SCOPE: CategoryScope = Object.freeze({ limited: false }) as CategoryScope

type ScopeProfile = {
  role?: string | null
  is_super_admin?: boolean | null
  active?: boolean | null
  category_limit?: unknown
} | null | undefined

const isLimitValue = (v: unknown): v is string => typeof v === 'string' && (v === NO_CATEGORY || CATEGORY_SLUG_RE.test(v))

/** A person who is never limited: owner / admin role, or a super admin. */
export function isNeverLimited(profile: ScopeProfile): boolean {
  return !!profile && (isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile))
}

/**
 * The scope of a person, from the user row they were loaded with. Pure.
 * No `category_limit` (null / undefined / column not there) = no limit. An array = limited to its valid entries (an empty list
 * sees nothing). Anything else (a malformed value) is a limit that allows nothing — never "everything".
 */
export function categoryScopeOf(profile: ScopeProfile): CategoryScope {
  if (!profile || isNeverLimited(profile)) return UNLIMITED_SCOPE
  const raw = profile.category_limit
  if (raw === null || raw === undefined) return UNLIMITED_SCOPE
  if (!Array.isArray(raw)) return { limited: true, allowed: new Set() }
  return { limited: true, allowed: new Set(raw.filter(isLimitValue)) }
}

/**
 * What a person may see of job / visit / plan / invoice records: their work categories AND, for a closer, only their own customers' and
 * jobs' records (lib/closer-scope.ts). Everyone else gets exactly `categoryScopeOf` back (no extra query anywhere).
 */
export function recordScopeOf(profile: ScopeProfile & { id?: string | null }): CategoryScope {
  const scope = categoryScopeOf(profile)
  return profile && isCloserScoped(profile) ? { ...scope, own: { userId: String(profile.id ?? '') } } : scope
}

/** Sees every record of the company (no category limit, not a closer)? Crew-wide things (a day sheet, a crew's link) ask this. */
export function seesEveryRecord(scope: CategoryScope): boolean {
  return !scope.limited && !scope.own
}

/** The closer rule's own jobs / customers, loaded only for a closer (the module pulls the thread readers). A failed read = none. */
async function ownRecords(admin: SupabaseClient, orgId: string, own: { userId: string }, kind: 'job' | 'customer', ids: readonly string[]): Promise<Set<string>> {
  const { closerCustomerIds, ownJobIds } = await import('@/lib/closer-scope')
  const who = { scoped: true, userId: own.userId, orgId }
  if (kind === 'job') return ownJobIds(admin, who, ids)
  return (await closerCustomerIds(admin, who, ids)) ?? new Set()
}

/** The ONE predicate: may a person with this scope see a record whose category is `slug` (blank / null = Not set)? */
export function categoryAllowed(scope: CategoryScope, slug: string | null | undefined): boolean {
  if (!scope.limited) return true
  const s = String(slug ?? '').trim()
  return scope.allowed.has(s || NO_CATEGORY)
}

/** A job's category for scope purposes: its own override, else its customer's (the same rule as the reports). */
export function jobAllowed(scope: CategoryScope, jobCategory: string | null | undefined, customerCategory: string | null | undefined): boolean {
  if (!scope.limited) return true
  return categoryAllowed(scope, effectiveCategory(jobCategory, customerCategory).slug)
}

/**
 * The scope as a PostgREST `or(...)` expression on a column of the table being read (`category` on customers / leads), or null
 * when the person is not limited. Slugs are checked against the slug pattern, so nothing else can reach the filter string.
 */
export function categoryOrFilter(scope: CategoryScope, column = 'category'): string | null {
  if (!scope.limited) return null
  const slugs = Array.from(scope.allowed).filter((s) => s !== NO_CATEGORY && CATEGORY_SLUG_RE.test(s))
  const parts: string[] = []
  if (slugs.length) parts.push(`${column}.in.(${slugs.join(',')})`)
  if (scope.allowed.has(NO_CATEGORY)) parts.push(`${column}.is.null`)
  // Nothing allowed: a value no row can hold (slugs start with a letter), so the filter matches nothing.
  return parts.length ? parts.join(',') : `${column}.eq.__nothing`
}

/** Add the scope to a query on a table with a `category` column. Unlimited: the query is returned untouched. */
export function applyCategoryScope<Q extends { or: (filters: string) => Q }>(query: Q, scope: CategoryScope, column = 'category'): Q {
  const f = categoryOrFilter(scope, column)
  return f ? query.or(f) : query
}

/* ------------------------------------------------------------------------ *
 * Writing the limit (owners / admins only — PUT /api/admin/users)
 * ------------------------------------------------------------------------ */

export type CategoryLimitInput = { ok: true; value: string[] | null } | { ok: false; error: string }

/**
 * Validate a limit an owner / admin sent. null / undefined = "All" (no limit). Otherwise a non-empty list of slugs that are on
 * THIS company's list (a slug from another company, or one that is not a category, is refused) and/or `__none`.
 */
export function resolveCategoryLimitInput(list: readonly Pick<Category, 'slug'>[], raw: unknown): CategoryLimitInput {
  if (raw === null || raw === undefined) return { ok: true, value: null }
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: 'Pick at least one category, or choose All' }
  const known = new Set(list.map((c) => c.slug))
  const out: string[] = []
  for (const v of raw) {
    if (v !== NO_CATEGORY && !(typeof v === 'string' && known.has(v))) return { ok: false, error: 'That category is not on your list' }
    if (!out.includes(v as string)) out.push(v as string)
  }
  return { ok: true, value: out }
}

/* ------------------------------------------------------------------------ *
 * Server side. Called with the service client; every query is scoped to the company.
 * ------------------------------------------------------------------------ */

const CHUNK = 400
let limitColumnMissing = false

/** Test hook: forget that the column was once seen missing. */
export function resetCategoryLimitColumnCache() {
  limitColumnMissing = false
}

/**
 * The scope of a person known only by id (reads their own row, company-scoped). The column not being there yet = no limit.
 * Any other read failure is a limit that allows nothing (fail closed).
 */
export async function loadCategoryScope(
  admin: SupabaseClient,
  orgId: string,
  viewer: { id?: string; userId?: string }
): Promise<CategoryScope> {
  const id = viewer.id ?? viewer.userId
  if (!id || limitColumnMissing) return UNLIMITED_SCOPE
  const { data, error } = await orgDb(admin, orgId).from('users').select('role, is_super_admin, active, category_limit').eq('id', id).maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'category_limit')) {
      limitColumnMissing = true
      return UNLIMITED_SCOPE
    }
    console.error('[category-scope] limit read failed', error)
    return { limited: true, allowed: new Set() }
  }
  // No such person in this company: not a limit to apply (the caller has no profile to serve anyway).
  return categoryScopeOf((data as ScopeProfile) ?? null)
}

/**
 * Scope for a profile. A full user row (`requireAuthApi` selects `*`) already carries `category_limit`, so this costs nothing; a
 * partial profile (no such key) is read once so a shortcut object can never mean "no limit".
 */
export async function resolveCategoryScope(
  admin: SupabaseClient,
  profile: { id: string; org_id: string } & NonNullable<ScopeProfile>
): Promise<CategoryScope> {
  if ('category_limit' in profile) return categoryScopeOf(profile)
  if (isNeverLimited(profile)) return UNLIMITED_SCOPE
  // Column not there yet (known from the once-per-instance probe): nobody is limited, no read.
  if (!(await limitCol())) return UNLIMITED_SCOPE
  return loadCategoryScope(admin, profile.org_id, { id: profile.id })
}

/** `customers.category` for these customers (blank = null). Column not there yet: everyone reads as Not set. Other errors throw. */
export async function customerCategoryMap(admin: SupabaseClient, orgId: string, customerIds: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  const ids = Array.from(new Set(customerIds.filter((x): x is string => typeof x === 'string' && !!x)))
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await orgDb(admin, orgId).from('customers').select('id, category').in('id', ids.slice(i, i + CHUNK))
    if (error) {
      if (isMissingColumn(error, 'category')) {
        for (const id of ids) out.set(id, null)
        return out
      }
      throw new Error(`category-scope: customer read: ${error.message}`)
    }
    for (const r of (data ?? []) as Array<{ id: string; category: string | null }>) out.set(r.id, r.category || null)
  }
  return out
}

/** A customer in scope? Unlimited: true without a query. A customer that does not exist is not in scope. */
export async function customerInScope(admin: SupabaseClient, orgId: string, scope: CategoryScope, customerId: string | null | undefined): Promise<boolean> {
  if (seesEveryRecord(scope)) return true
  if (!customerId) return false
  if (scope.own && !(await ownRecords(admin, orgId, scope.own, 'customer', [customerId])).has(customerId)) return false
  if (!scope.limited) return true
  const map = await customerCategoryMap(admin, orgId, [customerId])
  return map.has(customerId) && categoryAllowed(scope, map.get(customerId))
}

/** A lead in scope (its own `leads.category`; a lead that does not exist is not in scope)? */
export async function leadInScope(admin: SupabaseClient, orgId: string, scope: CategoryScope, leadId: string | null | undefined): Promise<boolean> {
  if (!scope.limited) return true
  if (!leadId) return false
  const { data, error } = await orgDb(admin, orgId).from('leads').select('id, category').eq('id', leadId).maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'category')) return categoryAllowed(scope, null)
    throw new Error(`category-scope: lead read: ${error.message}`)
  }
  return !!data && categoryAllowed(scope, (data as { category: string | null }).category)
}

/** A deal in scope: its customer's category; with no customer yet, its lead's. */
export async function dealInScope(
  admin: SupabaseClient,
  orgId: string,
  scope: CategoryScope,
  deal: { customer_id?: string | null; lead_id?: string | null }
): Promise<boolean> {
  if (!scope.limited) return true
  if (deal.customer_id) return customerInScope(admin, orgId, scope, deal.customer_id)
  if (deal.lead_id) return leadInScope(admin, orgId, scope, deal.lead_id)
  return categoryAllowed(scope, null)
}

type JobRow = { id: string; customer_id?: string | null }

/**
 * Which of these jobs are in scope: job override, else customer (effective category). Returns the ids that are. Unlimited: all of
 * them, no query. A job's own category column missing (migration not applied) = every job follows its customer.
 */
export async function inScopeJobIds(admin: SupabaseClient, orgId: string, scope: CategoryScope, rows: readonly JobRow[]): Promise<Set<string>> {
  if (scope.own) {
    const mine = await ownRecords(admin, orgId, scope.own, 'job', rows.map((r) => r.id))
    rows = rows.filter((r) => mine.has(r.id))
  }
  if (!scope.limited) return new Set(rows.map((r) => r.id))
  const own = new Map<string, string | null>()
  const ids = rows.map((r) => r.id)
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await orgDb(admin, orgId).from('production_jobs').select('id, category').in('id', ids.slice(i, i + CHUNK))
    if (error) {
      if (isMissingColumn(error, 'category')) break
      throw new Error(`category-scope: job read: ${error.message}`)
    }
    for (const r of (data ?? []) as Array<{ id: string; category: string | null }>) own.set(r.id, r.category || null)
  }
  const byCustomer = await customerCategoryMap(admin, orgId, rows.map((r) => r.customer_id ?? ''))
  const ok = new Set<string>()
  for (const r of rows) if (jobAllowed(scope, own.get(r.id), r.customer_id ? byCustomer.get(r.customer_id) : null)) ok.add(r.id)
  return ok
}

/** Keep only the job rows in scope (rows need `id` and `customer_id`). Unlimited: the same array, no query. */
export async function filterJobsToScope<T extends JobRow>(admin: SupabaseClient, orgId: string, scope: CategoryScope, rows: readonly T[]): Promise<T[]> {
  if (seesEveryRecord(scope)) return rows as T[]
  if (rows.length === 0) return []
  const ok = await inScopeJobIds(admin, orgId, scope, rows)
  return rows.filter((r) => ok.has(r.id))
}

/**
 * Keep only rows whose CUSTOMER is in scope (visits, plans, invoices without a job, deals…). `customerIdOf` returns the row's
 * customer id; a row with none counts as Not set. Unlimited: the same array, no query.
 */
export async function filterByCustomerScope<T>(
  admin: SupabaseClient,
  orgId: string,
  scope: CategoryScope,
  rows: readonly T[],
  customerIdOf: (row: T) => string | null | undefined
): Promise<T[]> {
  if (seesEveryRecord(scope)) return rows as T[]
  if (rows.length === 0) return []
  if (scope.own) {
    const mine = await ownRecords(admin, orgId, scope.own, 'customer', rows.map((r) => customerIdOf(r) ?? '').filter(Boolean))
    rows = rows.filter((r) => mine.has(customerIdOf(r) ?? ''))
  }
  if (!scope.limited) return rows as T[]
  const map = await customerCategoryMap(admin, orgId, rows.map((r) => customerIdOf(r) ?? ''))
  return rows.filter((r) => {
    const cid = customerIdOf(r)
    return categoryAllowed(scope, cid ? map.get(cid) : null) && (!cid || map.has(cid))
  })
}

/**
 * One job in scope? A job that does not exist is not in scope (callers already answer 404 for it). Unlimited: true, no query.
 */
export async function jobInScope(admin: SupabaseClient, orgId: string, scope: CategoryScope, jobId: string): Promise<boolean> {
  if (seesEveryRecord(scope)) return true
  const { data, error } = await orgDb(admin, orgId).from('production_jobs').select('id, customer_id').eq('id', jobId).maybeSingle()
  if (error) throw new Error(`category-scope: job read: ${error.message}`)
  if (!data) return false
  return (await inScopeJobIds(admin, orgId, scope, [data as JobRow])).has(jobId)
}

/**
 * The one-line job route gate: true = answer "Job not found". A person with no limit (everyone today, and every owner / admin)
 * costs nothing — no query. A limited person's read failing hides the job (fail closed).
 * Also THE door for closers' own-records rule (lib/closer-scope.ts, owner decision 2026-12-22): a closer reaches only jobs they sold,
 * whatever job-board grant they hold. Loaded only for a closer (the module pulls the thread readers).
 */
export async function jobHiddenFrom(
  admin: SupabaseClient,
  profile: { org_id: string; id?: string } & NonNullable<ScopeProfile>,
  jobId: string
): Promise<boolean> {
  if (isCloserScoped(profile)) {
    const { jobHiddenFromOwnScope, ownScopeOfProfile } = await import('@/lib/closer-scope')
    if (await jobHiddenFromOwnScope(admin, ownScopeOfProfile(profile), jobId)) return true
  }
  const scope = categoryScopeOf(profile)
  if (!scope.limited) return false
  try {
    return !(await jobInScope(admin, profile.org_id, scope, jobId))
  } catch (e) {
    console.error('[category-scope] job gate failed closed', e)
    return true
  }
}

/**
 * Keep only the rows of mixed job / customer things (invoices, billing targets) that are in scope: a row with a `jobId` follows its
 * JOB (override, else customer); a row without one follows its customer. Unlimited: the same array, no query.
 */
export async function filterJobOrCustomerRows<T>(
  admin: SupabaseClient,
  orgId: string,
  scope: CategoryScope,
  rows: readonly T[],
  keys: (row: T) => { jobId?: string | null; customerId?: string | null }
): Promise<T[]> {
  if (seesEveryRecord(scope)) return rows as T[]
  if (rows.length === 0) return []
  const withJob = rows.filter((r) => !!keys(r).jobId)
  const jobOk = await inScopeJobIds(
    admin,
    orgId,
    scope,
    withJob.map((r) => ({ id: keys(r).jobId as string, customer_id: keys(r).customerId ?? null }))
  )
  const noJob = rows.filter((r) => !keys(r).jobId)
  const customerOk = new Set(await filterByCustomerScope(admin, orgId, scope, noJob, (r) => keys(r).customerId ?? null))
  return rows.filter((r) => {
    const k = keys(r)
    return k.jobId ? jobOk.has(k.jobId) : customerOk.has(r)
  })
}

/**
 * Keep only rows whose LEAD is in scope (sales appointments…). A row with no lead counts as Not set. Unlimited: the same array,
 * no query. A read error throws (callers hide the rows).
 */
export async function filterByLeadScope<T>(
  admin: SupabaseClient,
  orgId: string,
  scope: CategoryScope,
  rows: readonly T[],
  leadIdOf: (row: T) => string | null | undefined
): Promise<T[]> {
  if (!scope.limited) return rows as T[]
  const ids = Array.from(new Set(rows.map((r) => leadIdOf(r)).filter((x): x is string => !!x)))
  const cat = new Map<string, string | null>()
  let columnMissing = false
  for (let i = 0; i < ids.length && !columnMissing; i += CHUNK) {
    const { data, error } = await orgDb(admin, orgId).from('leads').select('id, category').in('id', ids.slice(i, i + CHUNK))
    if (error) {
      if (isMissingColumn(error, 'category')) {
        columnMissing = true
        break
      }
      throw new Error(`category-scope: lead read: ${error.message}`)
    }
    for (const r of (data ?? []) as Array<{ id: string; category: string | null }>) cat.set(r.id, r.category || null)
  }
  return rows.filter((r) => {
    const id = leadIdOf(r)
    if (!id || columnMissing) return categoryAllowed(scope, null)
    return cat.has(id) ? categoryAllowed(scope, cat.get(id)) : false
  })
}

/** The columns a visit list must select for {@link filterVisitsToScope}. */
export const VISIT_SCOPE_COLS = 'id, customer_id, assigned_user_id, service_plan_id'
export type VisitScopeRow = { id: string; customer_id: string | null; assigned_user_id?: string | null; service_plan_id?: string | null }

/**
 * Keep only visits in scope: they follow their customer's category; for a closer, only visits that are theirs (`filterVisitsToOwn`:
 * assigned to them, or on their own customer and not sold by another rep). Everyone else: the same array, no query. Throws on a read error.
 */
export async function filterVisitsToScope<T extends VisitScopeRow>(admin: SupabaseClient, orgId: string, scope: CategoryScope, rows: readonly T[]): Promise<T[]> {
  const { own, ...category } = scope
  const kept = await filterByCustomerScope(admin, orgId, category as CategoryScope, rows, (r) => r.customer_id)
  if (!own) return kept
  const { filterVisitsToOwn } = await import('@/lib/closer-scope')
  return filterVisitsToOwn(admin, { scoped: true, userId: own.userId, orgId }, kept)
}

/**
 * One service visit (a `work_orders` row of type service_visit) in scope? The list's own rule ({@link filterVisitsToScope}). A visit that
 * does not exist is not in scope (callers already answer "not found" for it). Unlimited: true, no query. A read error throws.
 */
export async function visitInScope(admin: SupabaseClient, orgId: string, scope: CategoryScope, visitId: string): Promise<boolean> {
  if (seesEveryRecord(scope)) return true
  const { data, error } = await orgDb(admin, orgId).from('work_orders').select(VISIT_SCOPE_COLS).eq('id', visitId).maybeSingle()
  if (error) throw new Error(`category-scope: visit read: ${error.message}`)
  if (!data) return false
  return (await filterVisitsToScope(admin, orgId, scope, [data as unknown as VisitScopeRow])).length > 0
}

/**
 * Keep only deals (opportunities) in scope — the same rule as {@link dealInScope}: the deal's customer, else its lead, else Not set.
 * Rows need `customer_id` / `lead_id`. Unlimited: the same array, no query. A read error throws.
 */
export async function filterDealsToScope<T extends { customer_id?: string | null; lead_id?: string | null }>(
  admin: SupabaseClient,
  orgId: string,
  scope: CategoryScope,
  rows: readonly T[]
): Promise<T[]> {
  if (!scope.limited) return rows as T[]
  const withCustomer = rows.filter((r) => !!r.customer_id)
  const leadOnly = rows.filter((r) => !r.customer_id && !!r.lead_id)
  const keepC = new Set(await filterByCustomerScope(admin, orgId, scope, withCustomer, (r) => r.customer_id))
  const keepL = new Set(await filterByLeadScope(admin, orgId, scope, leadOnly, (r) => r.lead_id))
  return rows.filter((r) => (r.customer_id ? keepC.has(r) : r.lead_id ? keepL.has(r) : categoryAllowed(scope, null)))
}

/** A closer's own-records answer for one deal / project (lib/closer-scope.ts, loaded only for a closer). Everyone else: false, no query. */
async function hiddenFromCloser(admin: SupabaseClient, profile: { org_id: string; id?: string } & NonNullable<ScopeProfile>, link: { kind: 'deal' | 'project' | 'job'; id: string }): Promise<boolean> {
  if (!isCloserScoped(profile)) return false
  const { ownScopeOfProfile, workHiddenFromOwnScope } = await import('@/lib/closer-scope')
  return workHiddenFromOwnScope(admin, ownScopeOfProfile(profile), link)
}

/**
 * A sales document (quote, measurement, agreement, change order) for a closer: theirs when they made it, or when the deal / project / job
 * it is on is theirs. true = answer "not found". A document tied to nothing belongs to its maker only. Everyone else: false, no query.
 */
export async function salesDocHiddenFromCloser(
  admin: SupabaseClient,
  profile: { org_id: string; id?: string } & NonNullable<ScopeProfile>,
  doc: { created_by?: string | null; opportunity_id?: string | null; project_id?: string | null; job_id?: string | null }
): Promise<boolean> {
  if (!isCloserScoped(profile)) return false
  if (doc.created_by && doc.created_by === profile.id) return false
  // Any one of its links being theirs is enough, as in the database's own policy.
  for (const [kind, id] of [['deal', doc.opportunity_id], ['job', doc.job_id], ['project', doc.project_id]] as const) if (id && !(await hiddenFromCloser(admin, profile, { kind, id }))) return false
  return true
}

/**
 * The one-line deal route gate: true = answer "not found". No limit = no query. A limited person's read failing hides the deal
 * (fail closed). A deal that does not exist is hidden too (callers already answer 404 for it).
 * Also THE door for closers' own-records rule, as `jobHiddenFrom` is for jobs: a closer reaches only their own deals by id.
 */
export async function dealHiddenFrom(
  admin: SupabaseClient,
  profile: { org_id: string; id?: string } & NonNullable<ScopeProfile>,
  dealId: string
): Promise<boolean> {
  return (await hiddenFromCloser(admin, profile, { kind: 'deal', id: dealId })) || (await dealOutsideCategories(admin, profile, dealId))
}

/** The work-category half of the deal gate (no limit = no query; a read error hides). */
async function dealOutsideCategories(admin: SupabaseClient, profile: { org_id: string } & NonNullable<ScopeProfile>, dealId: string): Promise<boolean> {
  const scope = categoryScopeOf(profile)
  if (!scope.limited) return false
  try {
    const { data, error } = await orgDb(admin, profile.org_id).from('opportunities').select('id, customer_id, lead_id').eq('id', dealId).maybeSingle()
    if (error || !data) return true
    return !(await dealInScope(admin, profile.org_id, scope, data as { customer_id: string | null; lead_id: string | null }))
  } catch (e) {
    console.error('[category-scope] deal gate failed closed', e)
    return true
  }
}

/**
 * Proposal route gate: true = answer "not found". A proposal follows its deal (customer, else lead); one with no deal is Not set.
 * A closer reaches only quotes they made or quotes on their own deals. No limit and not a closer = no query; a read error hides it.
 */
export async function proposalHiddenFrom(
  admin: SupabaseClient,
  profile: { org_id: string; id?: string } & NonNullable<ScopeProfile>,
  proposalId: string
): Promise<boolean> {
  const scope = categoryScopeOf(profile)
  const closer = isCloserScoped(profile)
  if (!scope.limited && !closer) return false
  try {
    const { data, error } = await orgDb(admin, profile.org_id).from('proposals').select('id, created_by, opportunity_id, project_id').eq('id', proposalId).maybeSingle()
    if (error || !data) return true
    const doc = data as { created_by: string | null; opportunity_id: string | null; project_id: string | null }
    if (closer && (await salesDocHiddenFromCloser(admin, profile, doc))) return true
    if (!scope.limited) return false
    const oppId = doc.opportunity_id
    if (!oppId) return !categoryAllowed(scope, null)
    return await dealOutsideCategories(admin, profile, oppId)
  } catch (e) {
    console.error('[category-scope] proposal gate failed closed', e)
    return true
  }
}

/** Keep only proposals in scope (rows need `opportunity_id`): the deal's rule; no deal = Not set. Unlimited: same array, no query. */
export async function filterProposalsToScope<T extends { opportunity_id?: string | null }>(
  admin: SupabaseClient,
  orgId: string,
  scope: CategoryScope,
  rows: readonly T[]
): Promise<T[]> {
  if (!scope.limited) return rows as T[]
  const oppIds = Array.from(new Set(rows.map((r) => r.opportunity_id).filter((x): x is string => !!x)))
  const deals: Array<{ id: string; customer_id: string | null; lead_id: string | null }> = []
  for (let i = 0; i < oppIds.length; i += CHUNK) {
    const { data, error } = await orgDb(admin, orgId).from('opportunities').select('id, customer_id, lead_id').in('id', oppIds.slice(i, i + CHUNK))
    if (error) throw new Error(`category-scope: deal read: ${error.message}`)
    deals.push(...((data ?? []) as typeof deals))
  }
  const ok = new Set((await filterDealsToScope(admin, orgId, scope, deals)).map((d) => d.id))
  return rows.filter((r) => (r.opportunity_id ? ok.has(r.opportunity_id) : categoryAllowed(scope, null)))
}

/**
 * ", category_limit" for a hand-rolled profile select, or "" until migration 202612010050 is applied, so those routes
 * keep working before it (a select naming a missing column fails the whole profile read). The probe runs once per
 * server instance once the column is there (re-checked each minute while it is not): no per-request query.
 */
let limitColumnKnown: { present: boolean; at: number } | null = null
export async function limitCol(): Promise<string> {
  if (limitColumnKnown && (limitColumnKnown.present || Date.now() - limitColumnKnown.at < 60_000)) {
    return limitColumnKnown.present ? ', category_limit' : ''
  }
  // org-scope-ok: column probe, not company data (limit 0 reads no rows)
  let error: { code?: string; message?: string } | null
  try {
    // org-scope-ok: column probe, not company data (limit 0 reads no rows)
    ;({ error } = await createServiceClient().from('users').select('category_limit').limit(0))
  } catch {
    // No client (e.g. no service credentials): behave as "no limit column", never throw from an auth path, and do not cache.
    return ''
  }
  if (error && !isMissingColumn(error, 'category_limit')) {
    // A transient failure proves nothing about the column: ask for it (a real read then fails loudly, never opens a limit) and
    // probe again on the next call instead of caching "present".
    return ', category_limit'
  }
  limitColumnKnown = { present: !isMissingColumn(error, 'category_limit'), at: Date.now() }
  return limitColumnKnown.present ? ', category_limit' : ''
}

// ---- Id-keyed records that hang off a job, a visit or a customer (invoices, service plans, purchase orders, collections) ----

type GateProfile = { org_id: string; id?: string } & NonNullable<ScopeProfile>

/** A record that names a job, a work order and / or a customer, in scope? Job first, then work order, then customer; nothing named = Not set (never a closer's own). */
export async function refInScope(
  admin: SupabaseClient,
  orgId: string,
  scope: CategoryScope,
  ref: { jobId?: string | null; workOrderId?: string | null; customerId?: string | null }
): Promise<boolean> {
  if (seesEveryRecord(scope)) return true
  if (ref.jobId) return jobInScope(admin, orgId, scope, ref.jobId)
  if (ref.workOrderId) return workOrderInScope(admin, orgId, scope, ref.workOrderId)
  if (ref.customerId) return customerInScope(admin, orgId, scope, ref.customerId)
  return !scope.own && categoryAllowed(scope, null)
}

/** The columns {@link workOrderInScope} and the Work orders list need. */
type WorkOrderScopeRow = VisitScopeRow & { job_id: string | null; project_id?: string | null; created_by?: string | null }

/**
 * Keep only work orders in scope: a job's follows the job, a visit its customer. For a closer, only their own (`filterWorkOrdersToOwn`).
 * Everyone else: the same array, no query. Throws on a read error.
 */
export async function filterWorkOrdersToScope<T extends WorkOrderScopeRow>(admin: SupabaseClient, orgId: string, scope: CategoryScope, rows: readonly T[]): Promise<T[]> {
  const { own, ...category } = scope
  let kept = rows as T[]
  if (category.limited) {
    // Read through the job itself: a trade crew's row does not always name its customer.
    const ok = await Promise.all(rows.map((r) => refInScope(admin, orgId, category as CategoryScope, { jobId: r.job_id, customerId: r.customer_id })))
    kept = rows.filter((_r, i) => ok[i])
  }
  if (!own) return kept
  const { filterWorkOrdersToOwn } = await import('@/lib/closer-scope')
  return filterWorkOrdersToOwn(admin, { scoped: true, userId: own.userId, orgId }, kept)
}

/** One work order (visit or a job's trade crew), by the list's own rule. Missing = not in scope. */
export async function workOrderInScope(admin: SupabaseClient, orgId: string, scope: CategoryScope, workOrderId: string): Promise<boolean> {
  if (seesEveryRecord(scope)) return true
  const { data, error } = await orgDb(admin, orgId).from('work_orders').select(`job_id, project_id, created_by, ${VISIT_SCOPE_COLS}`).eq('id', workOrderId).maybeSingle()
  if (error) throw new Error(`category-scope: work order read: ${error.message}`)
  if (!data) return false
  return (await filterWorkOrdersToScope(admin, orgId, scope, [data as unknown as WorkOrderScopeRow])).length > 0
}

/** An invoice: a job invoice follows its job, any other its customer. Missing = not in scope. */
export async function invoiceInScope(admin: SupabaseClient, orgId: string, scope: CategoryScope, invoiceId: string): Promise<boolean> {
  if (seesEveryRecord(scope)) return true
  const { data, error } = await orgDb(admin, orgId).from('job_invoices').select('id, job_id, customer_id').eq('id', invoiceId).maybeSingle()
  if (error) throw new Error(`category-scope: invoice read: ${error.message}`)
  if (!data) return false
  const i = data as { job_id: string | null; customer_id: string | null }
  return refInScope(admin, orgId, scope, { jobId: i.job_id, customerId: i.customer_id })
}

/** A service plan follows its customer; for a closer, one another rep sold is not theirs. Missing = not in scope. */
export async function servicePlanInScope(admin: SupabaseClient, orgId: string, scope: CategoryScope, planId: string): Promise<boolean> {
  if (seesEveryRecord(scope)) return true
  const { data, error } = await orgDb(admin, orgId).from('service_plans').select('id, customer_id').eq('id', planId).maybeSingle()
  if (error) throw new Error(`category-scope: plan read: ${error.message}`)
  if (!data) return false
  const plan = data as { id: string; customer_id: string | null }
  return (await filterVisitsToScope(admin, orgId, scope, [{ id: plan.id, customer_id: plan.customer_id, service_plan_id: plan.id }])).length > 0
}

/** A purchase order follows its job, else its visit, else Not set. Missing = not in scope. */
export async function purchaseOrderInScope(admin: SupabaseClient, orgId: string, scope: CategoryScope, orderId: string): Promise<boolean> {
  if (seesEveryRecord(scope)) return true
  const { data, error } = await orgDb(admin, orgId).from('supplier_orders').select('id, job_id, work_order_id').eq('id', orderId).maybeSingle()
  if (error) throw new Error(`category-scope: purchase order read: ${error.message}`)
  if (!data) return false
  const o = data as { job_id: string | null; work_order_id: string | null }
  return refInScope(admin, orgId, scope, { jobId: o.job_id, workOrderId: o.work_order_id })
}

/** A door collection (cash / check a crew took) follows its customer. Missing = not in scope. */
export async function collectionInScope(admin: SupabaseClient, orgId: string, scope: CategoryScope, collectionId: string): Promise<boolean> {
  if (seesEveryRecord(scope)) return true
  const { data, error } = await orgDb(admin, orgId).from('visit_collections').select('id, customer_id').eq('id', collectionId).maybeSingle()
  if (error) throw new Error(`category-scope: collection read: ${error.message}`)
  if (!data) return false
  return refInScope(admin, orgId, scope, { customerId: (data as { customer_id: string | null }).customer_id })
}

/**
 * The one-line gate for an id-keyed record: true = answer "not found". No limit = no query, a sync-cheap false. A read error
 * hides the record (fail closed). A closer reaches only their own records ({@link recordScopeOf}). `inScope` is one of the *InScope helpers above.
 */
export async function recordHiddenFrom(
  admin: SupabaseClient,
  profile: GateProfile,
  id: string,
  inScope: (admin: SupabaseClient, orgId: string, scope: CategoryScope, id: string) => Promise<boolean>
): Promise<boolean> {
  const scope = recordScopeOf(profile)
  if (seesEveryRecord(scope)) return false
  try {
    return !(await inScope(admin, profile.org_id, scope, id))
  } catch (e) {
    console.error('[category-scope] record gate failed closed', e)
    return true
  }
}

/** Customer hidden from this person (their categories; a closer: not their own customer)? Unlimited: false, no query. A read failure hides it (fail closed). */
export async function customerHiddenFrom(
  admin: SupabaseClient,
  profile: { org_id: string; id?: string } & NonNullable<ScopeProfile>,
  customerId: string | null | undefined
): Promise<boolean> {
  const scope = recordScopeOf(profile)
  if (seesEveryRecord(scope)) return false
  try {
    return !(await customerInScope(admin, profile.org_id, scope, customerId))
  } catch (e) {
    console.error('[category-scope] customer gate failed closed', e)
    return true
  }
}

/**
 * A project follows its production job (override, else customer); a project with no job follows its own customer, else its deal's
 * customer / lead; one with none of those is Not set. Unlimited: false, no query. A read failure hides it. A closer reaches only a
 * project they own or whose deal is theirs.
 */
export async function projectHiddenFrom(
  admin: SupabaseClient,
  profile: { org_id: string; id?: string } & NonNullable<ScopeProfile>,
  projectId: string
): Promise<boolean> {
  if (await hiddenFromCloser(admin, profile, { kind: 'project', id: projectId })) return true
  const scope = categoryScopeOf(profile)
  if (!scope.limited) return false
  try {
    const db = orgDb(admin, profile.org_id)
    const { data: job } = await db.from('production_jobs').select('id').eq('project_id', projectId).limit(1).maybeSingle()
    if (job?.id) return !(await jobInScope(admin, profile.org_id, scope, String(job.id)))
    const { data: project, error } = await db.from('projects').select('id, customer_id, opportunity_id').eq('id', projectId).maybeSingle()
    if (error || !project) return true
    const p = project as { customer_id: string | null; opportunity_id: string | null }
    if (p.customer_id) return !(await customerInScope(admin, profile.org_id, scope, p.customer_id))
    if (p.opportunity_id) return await dealOutsideCategories(admin, profile, p.opportunity_id)
    return !categoryAllowed(scope, null)
  } catch (e) {
    console.error('[category-scope] project gate failed closed', e)
    return true
  }
}
