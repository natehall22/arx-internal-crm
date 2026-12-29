/**
 * Database side of the in-house Builders view (server only; shaping in lib/builders.ts). Every read goes through an existing loader:
 * who is a builder (customers.category = new_build, lib/builder-customer.ts), who may read a customer (`resolveCustomerAccess`), the lots
 * (`loadDevelopmentBoard` for the list, `loadCustomerProperties` + `loadLotFacts` for one builder), what is owed (`loadUnpaidInvoices`
 * capped by the one collection rule, totalled by `unpaidTotals`), notes (`getTimeline`), quotes (`mayQuote`). Company-scoped through orgDb.
 *
 * Money is decided HERE, on the server: a viewer without invoice-money access (or any field role) gets no `owes` / `money` at all, and
 * the unpaid reader is never called for them.
 */
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import type { SupabaseClient } from '@supabase/supabase-js'

import { NEW_BUILD_CATEGORY } from '@/lib/builder-customer'
import { builderCardOf, builderContactsOf, redactDrill, shapeBuilderDrill, type BuilderCard, type BuilderContact, type BuilderDrill, type BuilderMoney, type BuilderStatus, builderStatusOf, type DrillJob } from '@/lib/builders'
import { unpaidTotals } from '@/lib/billing-tiles'
import { applyCategoryScope, categoryScopeOf } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { tabsFor } from '@/lib/customer-file/access'
import { pickDefaultDealRow } from '@/lib/customer-file/default-deal'
import { mayQuote } from '@/lib/customer-file/quote-href'
import { formatYmdWeekday } from '@/lib/data-health'
import { jobIsCancelled } from '@/lib/development-board'
import { loadDevelopmentBoard } from '@/lib/development-board-db'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { PROPOSAL_STATUSES_SIGNING_ACCEPTS } from '@/lib/job-status-events'
import { loadLotFacts } from '@/lib/lot-stage-db'
import { chunks } from '@/lib/id-chunks'
import { closerCustomerIds, ownJobIds, ownScopeOfViewer } from '@/lib/closer-scope'
import { canSeeInvoiceMoney } from '@/lib/needs-doing'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { activeTrades, loadOrgTrades } from '@/lib/org-trades'
import { canAccessCustomerRecordsFromPermissionNames } from '@/lib/permissions'
import { loadCustomerProperties } from '@/lib/properties-db'
import { quoteBuilderHref } from '@/lib/quotes/package-quote'
import { canBillService } from '@/lib/service-billing-access'
import { loadUnpaidInvoices } from '@/lib/service-billing-db'
import { ymdInZone } from '@/lib/service-plans'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { canOpenDeal } from '@/lib/threads/api'
import { dealRefsFor, getTimeline, loadDeal } from '@/lib/threads/get-thread'
import { resolveThreadViewer, type ViewerProfile } from '@/lib/threads/viewer'
import { jobBoardOnCheckedRecord, canSeeProduction, isFieldRole, isOwnRecordsOnly, seesCompanyRecords, type DealRef, type ThreadViewer } from '@/lib/threads/visibility'
import { formatDateTimeInTimezone } from '@/lib/timezone'

/** At most this many builders on the page (a builder company has a handful; the cap keeps a bad category bulk-edit from loading thousands). */
export const BUILDERS_MAX = 300

export type BuilderViewAccess = {
  viewer: ThreadViewer
  orgId: string
  /** Invoice amounts (`canSeeInvoiceMoney`: reports:financials or billing), never for a field role. */
  money: boolean
  /** May email a statement: the statement route's own gate (`canBillService(...).bill`). */
  canStatement: boolean
}

type Profile = ViewerProfile & { org_id: string; role: string; custom_role_id?: string | null }

/**
 * Who may open the Builders view: anyone who may see customers today (customers:view / customers:edit), with property tools on,
 * EXCEPT field roles (setters, canvassers, inside sales, field techs: the deny runs first; the view shows job progress) and people
 * limited to some work categories (refused, like the Developments board).
 * null = no view (pages answer 404).
 */
export async function resolveBuilderViewAccess(admin: SupabaseClient, profile: Profile, authUserId: string): Promise<BuilderViewAccess | null> {
  const viewer = await resolveThreadViewer(admin, profile)
  // THE field-role classification (fieldRoleLike: setters, canvassers, inside sales, field techs, by slug or custom-role name), plus the thread rule.
  if (viewer.fieldRoleLike === true || isFieldRole(viewer)) return null
  // A person limited to some work categories does not get this view, the same rule as the Developments board
  // (app/ops/developments/page.tsx): lots, jobs and invoices here are not split by category.
  if (categoryScopeOf(profile).limited || viewer.categoryScope?.limited) return null
  const [perms, tools] = await Promise.all([resolveEffectivePermissionNames(admin, authUserId, profile), isOrgFeatureOn(profile.org_id, 'projectTools')])
  if (!tools || !canAccessCustomerRecordsFromPermissionNames(perms)) return null
  const [money, canStatement] = await Promise.all([
    canSeeInvoiceMoney(admin, profile as never, perms).catch(() => false),
    canBillService(admin, profile as never).then((c) => c.bill).catch(() => false),
  ])
  return { viewer, orgId: profile.org_id, money, canStatement }
}

type BuilderRow = { id: string; name: string | null; phone: string | null; email: string | null; contacts?: unknown }

/** The company's builders the viewer may read (category new_build, inside their work categories, and `resolveCustomerAccess().read`). */
async function readableBuilders(admin: SupabaseClient, viewer: ThreadViewer, ids?: string[]): Promise<BuilderRow[]> {
  const db = orgDb(admin, viewer.orgId)
  let q = db.from('customers').select('id, name, phone, email').eq('category', NEW_BUILD_CATEGORY)
  if (ids) q = q.in('id', ids)
  if (viewer.categoryScope) q = applyCategoryScope(q, viewer.categoryScope)
  const { data, error } = await q.order('name', { ascending: true }).limit(BUILDERS_MAX)
  if (error) {
    // Before the category column there are no builders (the Customer File says the same).
    if (isMissingColumn(error, 'category')) return []
    throw new Error(`builders: read builders: ${error.message}`)
  }
  const rows = (data ?? []) as BuilderRow[]
  if (seesCompanyRecords(viewer)) return rows
  // Closers: their own customers only (lib/closer-scope.ts, the same rule as the Customer File).
  if (isOwnRecordsOnly(viewer)) {
    const own = await closerCustomerIds(admin, ownScopeOfViewer(viewer), rows.map((r) => r.id))
    return rows.filter((r) => own?.has(r.id))
  }
  // Closers and the like: only builders whose file they may open. The Customer File's rule (`resolveCustomerAccess`: read = can open
  // at least one of the customer's deals, `canOpenDeal`), read for every builder at once instead of one builder at a time.
  const open = new Set<string>()
  try {
    for (const part of chunks(rows.map((r) => r.id))) {
      const { data: deals, error: dealError } = await db.from('opportunities').select('id, customer_id, owner_user_id, setter_user_id').in('customer_id', part)
      if (dealError) throw new Error(dealError.message)
      const list = (deals ?? []) as Array<{ id: string; customer_id: string; owner_user_id: string | null; setter_user_id: string | null }>
      for (const ids of chunks(list.map((d) => d.id))) {
        const refs = await dealRefsFor(admin, viewer.orgId, ids)
        for (const d of list) if (ids.includes(d.id) && canOpenDeal(viewer, refs.get(d.id) ?? d)) open.add(d.customer_id)
      }
    }
  } catch (e) {
    // Fails closed: a failed read shows no builders rather than every builder.
    console.error('builders: deal access read failed', e)
    return []
  }
  return rows.filter((r) => open.has(r.id))
}

/** The viewer's readable builders with their saved contacts, for the Directory. Same list and rule as the Builders view. */
export async function loadBuilderContactRows(admin: SupabaseClient, access: BuilderViewAccess, only?: string[]): Promise<BuilderRow[]> {
  const rows = await readableBuilders(admin, access.viewer, only)
  if (rows.length === 0) return rows
  const saved = new Map<string, unknown>()
  for (const ids of chunks(rows.map((r) => r.id))) {
    // Before the contacts migration (or on any read error): each builder's own name / phone / email.
    const { data, error } = await orgDb(admin, access.orgId).from('customers').select('id, contacts').in('id', ids)
    if (error && !isMissingColumn(error, 'contacts')) console.error('builders: contacts read failed', error)
    for (const r of (data ?? []) as Array<{ id: string; contacts?: unknown }>) saved.set(r.id, r.contacts)
  }
  return rows.map((r) => ({ ...r, contacts: saved.get(r.id) ?? null }))
}

/** Sees every builder's production (the job side): owners, the job board, managers (canSeeProduction's company-wide branch). */
export function seesAllProduction(v: ThreadViewer): boolean {
  return !isFieldRole(v) && seesCompanyRecords(v)
}

/**
 * The jobs whose production this viewer may see: all for company-wide viewers; otherwise only jobs whose deal (job → project →
 * opportunity) passes `canSeeProduction` (a closer who owns that deal). Anything else shows as "exists" only. Fails closed.
 */
async function productionJobIds(admin: SupabaseClient, viewer: ThreadViewer, jobs: ReadonlyArray<{ id: string; project_id?: string | null }>): Promise<Set<string>> {
  if (seesAllProduction(viewer)) return new Set(jobs.map((j) => j.id))
  // Closers: the jobs they sold (lib/closer-scope.ts); anything else shows as "exists".
  if (isOwnRecordsOnly(viewer)) return ownJobIds(admin, ownScopeOfViewer(viewer), jobs.map((j) => j.id))
  const out = new Set<string>()
  const db = orgDb(admin, viewer.orgId)
  try {
    const projectIds = Array.from(new Set(jobs.map((j) => j.project_id).filter((x): x is string => !!x)))
    const dealOf = new Map<string, string>()
    for (const part of chunks(projectIds)) {
      const { data, error } = await db.from('projects').select('id, opportunity_id').in('id', part)
      if (error) throw new Error(error.message)
      for (const p of (data ?? []) as Array<{ id: string; opportunity_id: string | null }>) if (p.opportunity_id) dealOf.set(p.id, p.opportunity_id)
    }
    const refs = new Map<string, DealRef>()
    for (const part of chunks(Array.from(new Set(dealOf.values())))) (await dealRefsFor(admin, viewer.orgId, part)).forEach((v, k) => refs.set(k, v))
    for (const j of jobs) {
      const deal = j.project_id ? dealOf.get(j.project_id) : undefined
      const ref = deal ? refs.get(deal) : undefined
      if (ref && canSeeProduction(viewer, ref)) out.add(j.id)
    }
  } catch (e) {
    console.error('builders: production access read failed', e)
    return new Set()
  }
  return out
}

/** Live (not cancelled) jobs per builder. A missing property_id column reads the jobs without it (no lot part). */
async function liveJobsOf(admin: SupabaseClient, orgId: string, customerIds: string[]): Promise<Array<DrillJob & { customer_id: string; project_id?: string | null }>> {
  if (customerIds.length === 0) return []
  const db = orgDb(admin, orgId)
  const cols = (withProperty: boolean) => `id, customer_id, project_id, job_number, status, cancelled_at, scheduled_date, started_at, completed_at, created_at${withProperty ? ', property_id' : ''}`
  const out: Array<DrillJob & { customer_id: string; cancelled_at: string | null }> = []
  const read = (withProperty: boolean) => selectIn<unknown>(customerIds, (part, from, to) => db.from('production_jobs').select(cols(withProperty)).in('customer_id', part).order('id').range(from, to))
  const data = await read(true)
    .catch((error) => { if (isMissingColumn(error, 'property_id')) return read(false); throw error })
    .catch((error: Error) => { throw new Error(`builders: read jobs: ${error.message}`) })
  for (const r of data as Array<DrillJob & { customer_id: string; cancelled_at: string | null }>) out.push({ ...r, property_id: r.property_id ?? null })
  return out.filter((j) => !jobIsCancelled(j))
}

/** Each builder's unpaid invoices by the one list (company-wide read, grouped), or null when it could not be read. */
async function owedByCustomer(admin: SupabaseClient, orgId: string, today: string): Promise<{ byId: Map<string, BuilderMoney>; capped: boolean } | null> {
  const loaded = await loadUnpaidInvoices(admin, orgId).catch((e) => {
    console.error('builders: unpaid invoices failed', e)
    return null
  })
  if (!loaded) return null
  const rows = new Map<string, typeof loaded.rows>()
  for (const r of loaded.rows) if (!r.billedTo) rows.set(r.customerId, [...(rows.get(r.customerId) ?? []), r])
  const out = new Map<string, BuilderMoney>()
  rows.forEach((list, id) => {
    const t = unpaidTotals(list, today)
    out.set(id, { owedCents: t.owedCents, overdueCents: t.overdueCents, count: t.count, ...(loaded.capped ? { capped: true } : {}) })
  })
  return { byId: out, capped: loaded.capped }
}

export type BuildersList = { builders: BuilderCard[]; /** The lot read hit the board's cap: counts may be partial. */ truncated: boolean; money: boolean }

/** The Builders page: one card per readable builder. */
export async function loadBuildersList(admin: SupabaseClient, access: BuilderViewAccess): Promise<BuildersList> {
  const { viewer, orgId } = access
  const builders = await readableBuilders(admin, viewer)
  if (builders.length === 0) return { builders: [], truncated: false, money: access.money }
  const ids = builders.map((b) => b.id)
  const tz = await loadOrgTimeZone(admin, orgId)
  const today = ymdInZone(new Date(), tz)
  const [boards, jobs, owed] = await Promise.all([
    // The Developments board's own reader (active development lots, each with its stage), only these builders' lots. No money: the
    // card's dollars come from the unpaid list.
    Promise.all(chunks(ids).map((part) => loadDevelopmentBoard(admin, orgId, { customerIds: part }))),
    liveJobsOf(admin, orgId, ids),
    access.money ? owedByCustomer(admin, orgId, today) : Promise.resolve(undefined),
  ])
  const lots = boards.flatMap((b) => b.lots)
  const lotsBy = new Map<string, typeof lots>()
  for (const l of lots) lotsBy.set(l.customerId, [...(lotsBy.get(l.customerId) ?? []), l])
  // Over the board's cap: which builders' lots were cut short (an exact count per builder, only then).
  const short = boards.some((b) => b.truncated) ? await shortBuilders(admin, orgId, ids, lotsBy) : new Set<string>()
  const jobCount = new Map<string, number>()
  for (const j of jobs) jobCount.set(j.customer_id, (jobCount.get(j.customer_id) ?? 0) + 1)
  const allProduction = seesAllProduction(viewer)
  const cards = builders.map((b) => {
    const base = builderCardOf({ id: b.id, name: b.name, liveJobCount: jobCount.get(b.id) ?? 0 }, lotsBy.get(b.id) ?? [])
    // Progress is production: a deal-scoped viewer (closer) sees that lots exist, not how far along they are.
    const card: BuilderCard = { ...base, ...(allProduction ? {} : { percentDone: null, progressHidden: true }), ...(short.has(b.id) ? { lotsShort: true } : {}) }
    if (!access.money) return card
    return { ...card, owes: owed === null || owed === undefined ? null : owed.byId.get(b.id) ?? { owedCents: 0, overdueCents: 0, count: 0, ...(owed.capped ? { capped: true } : {}) } }
  })
  return { builders: cards, truncated: short.size > 0, money: access.money }
}

/** Builders whose active development lots number more than the board returned for them. */
async function shortBuilders(admin: SupabaseClient, orgId: string, ids: string[], loaded: Map<string, unknown[]>): Promise<Set<string>> {
  const out = new Set<string>()
  const db = orgDb(admin, orgId)
  await Promise.all(ids.map(async (id) => {
    const { count, error } = await db.from('properties').select('id', { count: 'exact', head: true }).eq('customer_id', id).eq('active', true).not('community', 'is', null).neq('community', '')
    if (error || (count ?? 0) > (loaded.get(id)?.length ?? 0)) out.add(id)
  }))
  return out
}

export type BuilderQuote = { id: string; number: string | null; status: string; href: string }
export type BuilderChangeOrder = { id: string; number: string; description: string; jobId: string | null }
export type BuilderNote = { id: string; author: string; body: string; at: string }
export type BuilderUnpaid = { id: string; number: string; balanceCents: number; due: string | null; overdue: boolean }

export type BuilderPanel = {
  id: string
  name: string
  phone: string | null
  email: string | null
  status: BuilderStatus
  drill: BuilderDrill
  /** Open quotes on the builder's deals the viewer may open. null = the viewer may not see quotes (pricing-barred). */
  quotes: BuilderQuote[] | null
  /** Change orders waiting on the builder's signature. null = not shown to this viewer. */
  changeOrders: BuilderChangeOrder[] | null
  contacts: BuilderContact[]
  /** Latest notes and calls on the builder's file (the thread's own read rules). null = could not be read, or no deal to read from. */
  notes: BuilderNote[] | null
  /** Office / owners only. Missing = the viewer may not see money; null = could not be read. */
  money?: (BuilderMoney & { invoices: BuilderUnpaid[] }) | null
  actions: {
    /** New quote on the builder's main deal (mayQuote), or null. */
    quoteHref: string | null
    /** The deal a logged call goes on (ContactActions); null = no deal the viewer may open. */
    logDealId: string | null
    /** Email a statement (POST /api/customers/[id]/statement). */
    statement: boolean
    /** Open the job page (where lot work is added). */
    openJobs: boolean
    /** Add lot work = jobs:edit on the job page's lot card. */
    addLotWork: boolean
  }
}

/** Reads the contacts column; before the migration (or on any read error) the customer row's own contact. */
async function readContacts(admin: SupabaseClient, orgId: string, b: BuilderRow): Promise<BuilderContact[]> {
  const { data, error } = await orgDb(admin, orgId).from('customers').select('contacts').eq('id', b.id).maybeSingle()
  if (error && !isMissingColumn(error, 'contacts')) console.error('builders: contacts read failed', error)
  return builderContactsOf({ ...b, contacts: error ? null : (data as { contacts?: unknown } | null)?.contacts })
}

/**
 * One builder's panel. null = not a builder of this company, or the viewer may not read it (404). Every id is loaded org-scoped and
 * checked against the viewer before anything else is read.
 */
export async function loadBuilderPanel(admin: SupabaseClient, access: BuilderViewAccess, customerId: string): Promise<BuilderPanel | null> {
  const { viewer, orgId } = access
  if (typeof customerId !== 'string' || !/^[0-9a-f-]{36}$/i.test(customerId)) return null
  const [builder] = await readableBuilders(admin, viewer, [customerId])
  if (!builder) return null
  const read = await resolveCustomerAccess(admin, viewer, customerId)
  if (!read?.read) return null
  const db = orgDb(admin, orgId)
  const tz = await loadOrgTimeZone(admin, orgId)
  const today = ymdInZone(new Date(), tz)

  const [props, jobs, trades, contacts, dealRows] = await Promise.all([
    loadCustomerProperties(admin, orgId, customerId, { includeInactive: false, accessNotes: read.accessNotes }),
    liveJobsOf(admin, orgId, [customerId]),
    loadOrgTrades(admin, orgId).then(activeTrades).catch(() => []),
    readContacts(admin, orgId, builder),
    db.from('opportunities').select('id, status, owner_user_id, setter_user_id, address_text, lead_id, created_at').eq('customer_id', customerId).order('created_at', { ascending: false }).limit(200),
  ])
  const facts = await loadLotFacts(admin, orgId, props.properties.map((p) => p.id), today)
  const tradeName = new Map(trades.map((t) => [t.slug, t.label]))
  // Production (job numbers, work, dates, stages) only where the viewer may see it (canSeeProduction per deal); the rest shows as "exists".
  const visibleJobs = await productionJobIds(admin, viewer, jobs)
  const drill = redactDrill(shapeBuilderDrill(props.properties, jobs, facts, { trade: (s) => tradeName.get(s) ?? s, day: formatYmdWeekday }), visibleJobs)

  // The builder's deals this viewer may open (the Customer File's rule), newest first; the main one is the file's default deal.
  type DealRow = { id: string; status: string | null; owner_user_id: string | null; setter_user_id: string | null; address_text: string | null; lead_id: string | null }
  const deals = ((dealRows.data ?? []) as DealRow[])
  const refs = await dealRefsFor(admin, orgId, deals.map((d) => d.id))
  const openable = deals.filter((d) => canOpenDeal(viewer, refs.get(d.id) ?? d))
  const main = pickDefaultDealRow(openable)

  const quotesOn = !viewer.pricingBarred && !viewer.setterLike
  const jobIds = jobs.map((j) => j.id)
  const [quotes, changeOrders, notes, money] = await Promise.all([
    quotesOn ? readOpenQuotes(admin, orgId, openable.map((d) => d.id)) : Promise.resolve(null),
    quotesOn ? readWaitingChangeOrders(admin, orgId, jobIds.filter((id) => visibleJobs.has(id))) : Promise.resolve(null),
    main ? readNotes(admin, viewer, main.id, tz) : Promise.resolve(null),
    // Money: never read for someone who may not see it.
    access.money
      ? loadUnpaidInvoices(admin, orgId, { customerId, jobIds })
          .then((loaded) => {
            if (!loaded) return null
            const rows = loaded.rows.filter((r) => !r.billedTo) // a bank's draw is not the builder owing
            const t = unpaidTotals(rows, today)
            const invoices = rows.map((r) => ({ id: r.id, number: r.invoiceNumber, balanceCents: r.balanceCents, due: r.dueAt ? formatYmdWeekday(String(r.dueAt).slice(0, 10)) : null, overdue: unpaidTotals([r], today).overdueCount > 0 }))
            return { owedCents: t.owedCents, overdueCents: t.overdueCents, count: t.count, invoices, ...(loaded.capped ? { capped: true } : {}) }
          })
          .catch((e) => { console.error('builders: unpaid failed', e); return null })
      : Promise.resolve(undefined),
  ])

  const hasJob = jobs.length > 0
  const panel: BuilderPanel = {
    id: builder.id,
    name: builder.name?.trim() || 'Builder',
    phone: builder.phone,
    email: builder.email,
    status: builderStatusOf(jobs.length),
    drill,
    quotes,
    changeOrders,
    contacts,
    notes,
    actions: {
      quoteHref: main && mayQuote(tabsFor(viewer, { hasJob }), viewer) ? quoteBuilderHref({ opportunityId: main.id, customerName: builder.name, customerAddress: main.address_text }) : null,
      logDealId: main?.id ?? null,
      statement: access.canStatement,
      openJobs: jobBoardOnCheckedRecord(viewer), // each job page runs its own gate (jobHiddenFrom)
      addLotWork: viewer.ownerLike || viewer.jobEdit,
    },
  }
  if (money !== undefined) panel.money = money
  return panel
}

/** Open quotes (draft / sent / viewed: the statuses signing still accepts) on the given deals. A failed read is an empty list, logged. */
async function readOpenQuotes(admin: SupabaseClient, orgId: string, dealIds: string[]): Promise<BuilderQuote[]> {
  type Row = { id: string; proposal_number: string | null; status: string; created_at: string }
  const parts = await Promise.all(chunks(dealIds).map(async (part) => {
    const { data, error } = await orgDb(admin, orgId).from('proposals').select('id, proposal_number, status, created_at').in('opportunity_id', part).in('status', [...PROPOSAL_STATUSES_SIGNING_ACCEPTS]).order('created_at', { ascending: false }).limit(50)
    if (error) throw new Error(error.message)
    return (data ?? []) as Row[]
  })).catch((e) => {
    console.error('builders: quotes failed', e)
    return [] as Row[][]
  })
  return parts.flat().sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 50).map((p) => ({ id: p.id, number: p.proposal_number, status: p.status, href: `/proposals/${p.id}` }))
}

/** Change orders sent to the builder and not signed yet (`pending_customer`) on the builder's jobs. A failed read is an empty list, logged. */
async function readWaitingChangeOrders(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<BuilderChangeOrder[]> {
  type Row = { id: string; co_number: string; description: string | null; job_id: string | null }
  const parts = await Promise.all(chunks(jobIds).map(async (part) => {
    const { data, error } = await orgDb(admin, orgId).from('job_change_orders').select('id, co_number, description, job_id').in('job_id', part).eq('status', 'pending_customer').limit(50)
    if (error) throw new Error(error.message)
    return (data ?? []) as Row[]
  })).catch((e) => {
    console.error('builders: change orders failed', e)
    return [] as Row[][]
  })
  return parts.flat().slice(0, 50).map((c) => ({ id: c.id, number: c.co_number, description: (c.description ?? '').slice(0, 200), jobId: c.job_id }))
}

async function readNotes(admin: SupabaseClient, viewer: ThreadViewer, dealId: string, tz: string): Promise<BuilderNote[] | null> {
  try {
    const deal = await loadDeal(admin, viewer.orgId, dealId, viewer.categoryScope)
    if (!deal) return null
    const t = await getTimeline(admin, viewer, deal, { scope: 'customer', humanOnly: true, limit: 5 })
    return t.messages.filter((m) => !m.deleted && m.body?.trim()).map((m) => ({ id: m.id, author: m.author_name || 'Someone', body: m.body.slice(0, 400), at: formatDateTimeInTimezone(m.created_at, tz) }))
  } catch (e) {
    console.error('builders: notes failed', e)
    return null
  }
}
