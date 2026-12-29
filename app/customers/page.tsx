import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { requireAuth } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { PageShell } from '@/components/ui/page-shell'
import CustomersPageClient from '@/components/customers/CustomersPageClient'
import { canAccessCustomerRecordsFromPermissionNames, isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { notFound } from 'next/navigation'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { resolveServicePlanAccess } from '@/lib/service-plans-access'
import { loadPlanCustomerIds } from '@/lib/service-plans-db'
import { applyCategoryScope, categoryScopeOf } from '@/lib/category-scope'
import { loadCustomerCategories, loadOrgCategories } from '@/lib/categories-db'
import { customerFileDefaultFor } from '@/lib/customer-file/redirects'
import { loadOrgProfile } from '@/lib/org-profile'
import { loadLastContacts } from '@/lib/customer-last-contact'
import { customerTiles, customerViewFromParam } from '@/lib/customer-tiles'
import { canSeeInvoiceMoney } from '@/lib/needs-doing'
import { loadUnpaidInvoices } from '@/lib/service-billing-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { isWonWindow } from '@/lib/pipeline-tiles'
import { loadDealTileIds, resolvePipelineScope } from '@/lib/pipeline-scope'
import { tickerWindows } from '@/lib/ticker-windows'
import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { closerCustomerIds, ownScopeOfProfile } from '@/lib/closer-scope'
import { chunks as idChunks } from '@/lib/id-chunks'
import { orgDb } from '@/lib/supabase/org-db'
import { loadMySuggestion } from '@/lib/gopher/suggestions'

/** Every row of a "who bought" read (400 customers can have more than 1,000 projects); a failure is reported, not thrown. */
async function everyRow(read: Parameters<typeof fetchSupabaseAllPages<{ customer_id: string | null }>>[0]) {
  try {
    return { rows: await fetchSupabaseAllPages<{ customer_id: string | null }>(read), failed: false }
  } catch (e) {
    console.error('customers: bought read failed', e)
    return { rows: [] as Array<{ customer_id: string | null }>, failed: true }
  }
}

export default async function CustomersPage({
  searchParams,
}: {
  searchParams?: { q?: string; view?: string; won?: string; area?: string }
}) {
  const { profile, authUser } = await requireAuth()
  const supabase = createClient()
  const customerPermissions = await resolveEffectivePermissionNames(createServiceClient(), authUser.id, profile)
  if (!canAccessCustomerRecordsFromPermissionNames(customerPermissions)) {
    notFound()
  }

  const query = String(searchParams?.q ?? '').trim()
  const rep = isRepLikeCustomerRecordRole(profile.role)

  // Reads that do not depend on which customers are listed start now, alongside the list (the page used to wait for each in turn).
  // Same loaders, same gates and catches as before; each is awaited where its value is used below.
  const adminForCategories = createServiceClient()
  const orgCategoriesPromise = loadOrgCategories(adminForCategories, profile.org_id)
  // Service plans on: anyone with a plan (any status) has bought — a "New customer + plan" has no project or won deal.
  // Recurring / One-time (active plan or not) only for viewers who may see plans.
  const plansPromise = (async () => {
    const plansAccess = rep ? null : await resolveServicePlanAccess(adminForCategories, authUser.id, profile).catch(() => null)
    const planIds = plansAccess?.feature ? await loadPlanCustomerIds(adminForCategories, profile.org_id).catch(() => null) : null
    return { plansAccess, planIds }
  })()
  const orgProfilePromise = loadOrgProfile(adminForCategories, profile.org_id)
  const timeZonePromise = loadOrgTimeZone(adminForCategories, profile.org_id)
  // How many customers owe on a sent invoice — only for someone who may see invoice amounts (intersected with the rows further down).
  const unpaidPromise = (async () => {
    if (rep || !(await canSeeInvoiceMoney(adminForCategories, profile, customerPermissions).catch(() => false))) return undefined
    return loadUnpaidInvoices(adminForCategories, profile.org_id).then((u) => (u ? { ...u, rows: u.rows.filter((r) => !r.billedTo) } : u) /* a bank's draw is not the customer owing */).catch((e) => { console.error('customers: unpaid invoices failed', e); return null })
  })()
  // Settle the early reads even if the list read below throws first (no unobserved rejection); each is awaited for real further down.
  for (const p of [orgCategoriesPromise, orgProfilePromise, timeZonePromise] as Promise<unknown>[]) p.catch(() => undefined)

  let customers: any[] = []
  // A read that failed is said on screen; it must never look like an empty company.
  let listFailed = false
  let wonWindow: 'won_week' | 'won_prev' | null = null
  let areaName: string | null = null
  let areaRows: Array<{ id: string; created_at?: string | null } & Record<string, unknown>> | null = null
  if (rep) {
    // Reps / closers see only their own customers: a deal or job of theirs (lib/closer-scope.ts, the one rule).
    const own = await closerCustomerIds(adminForCategories, { ...ownScopeOfProfile(profile), scoped: true })
    const customerIds = Array.from(own ?? [])
    if (customerIds.length > 0) {
      // The ids were decided by the rule above, so they are read with the service client (company-scoped), per chunk of ids
      // (lib/id-chunks.ts: one long `.in()` URL fails), newest first. Bought = a project or a won deal (same test as everyone else's list).
      const db = orgDb(adminForCategories, profile.org_id)
      const parts = await Promise.all(idChunks(customerIds).map(async (part) => {
        const [list, proj, won] = await Promise.all([
          applyCategoryScope(db.from('customers').select('id, name, phone, email, address_text, created_at').in('id', part), categoryScopeOf(profile)).order('created_at', { ascending: false }).limit(1000),
          everyRow((from, to) => db.from('projects').select('customer_id').in('customer_id', part).order('id').range(from, to)),
          everyRow((from, to) => db.from('opportunities').select('customer_id').eq('status', 'won').in('customer_id', part).order('id').range(from, to)),
        ])
        const bought = new Set([...proj.rows, ...won.rows].map((r) => r.customer_id))
        return { failed: !!list.error || proj.failed || won.failed, rows: ((list.data ?? []) as Array<{ id: string; created_at: string | null }>).map((c) => ({ ...c, bought: bought.has(c.id) })) }
      }))
      listFailed = parts.some((part) => part.failed)
      customers = parts.flatMap((part) => part.rows).sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
    }
  } else {
    // Non-reps: ALL the org's customers, newest first. The table filters (Customers / Prospects) and searches them, a ?q= link too.
    let customerQuery = supabase.from('customers').select('id, name, phone, email, address_text, created_at').eq('org_id', profile.org_id)
    // Limited to some work categories: only customers inside them (no-op for everyone else).
    customerQuery = applyCategoryScope(customerQuery, categoryScopeOf(profile))
    // The Opportunities "Won this week" tile (when won deals live here): only the customers of the deals it counted, read from the same
    // SQL ids (public.pipeline_deal_tile_ids) under the viewer's own deal scope. Not readable = the usual list and no filter shown.
    const won = searchParams?.won
    if (isWonWindow(won)) {
      const scopeAdmin = createServiceClient()
      const scope = await resolvePipelineScope(scopeAdmin, authUser.id, profile as never).catch(() => null)
      if (scope?.canViewDeals) {
        const w = tickerWindows(await loadOrgTimeZone(scopeAdmin, profile.org_id))
        const dealIds = await loadDealTileIds(scopeAdmin, scope, won, w)
        if (dealIds) {
          const custIds = new Set<string>()
          for (let i = 0; i < dealIds.length; i += 400) {
            const { data: opps, error } = await scopeAdmin.from('opportunities').select('customer_id').eq('org_id', profile.org_id).in('id', dealIds.slice(i, i + 400))
            if (error) listFailed = true
            for (const o of opps ?? []) if (o.customer_id) custIds.add(o.customer_id as string)
          }
          wonWindow = won
          customerQuery = customerQuery.in('id', custIds.size ? Array.from(custIds) : ['00000000-0000-0000-0000-000000000000'])
        }
      }
    }
    // A Gopher suggestion's "See customers": the homes it counted, from the person's own suggestion. Not theirs / hidden = the usual list.
    const area = searchParams?.area ? await loadMySuggestion(createServiceClient(), profile, searchParams.area) : null
    if (area?.name && area.customerIds?.length) {
      areaName = area.name
      // The ids are read in chunks (one long `.in()` URL fails), under the same category rule, newest first like the list.
      areaRows = (await Promise.all(idChunks(area.customerIds).map(async (part) => {
        const read = await applyCategoryScope(supabase.from('customers').select('id, name, phone, email, address_text, created_at').eq('org_id', profile.org_id).in('id', part), categoryScopeOf(profile))
        if (read.error) listFailed = true
        return read.data ?? []
      }))).flat().sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
    }
    // Every one, read 1,000 at a time (one read stops at 1,000; the search and the tiles work on these rows).
    let data = areaRows
    if (!data) {
      const ordered = customerQuery.order('created_at', { ascending: false }).order('id')
      data = []
      for (let from = 0; ; from += 1000) {
        const page = await ordered.range(from, from + 999)
        if (page.error) { listFailed = true; break }
        data.push(...((page.data ?? []) as NonNullable<typeof data>))
        if ((page.data ?? []).length < 1000) break
      }
    }
    const ids = (data ?? []).map((c) => c.id as string)
    // Who has bought (a project or a won deal): asked only for the customers on screen, so no row cap can mislabel anyone.
    const buyers = new Set<string>()
    const chunks: string[][] = []
    for (let i = 0; i < ids.length; i += 400) chunks.push(ids.slice(i, i + 400))
    // Every chunk at once (the same two reads per chunk as before; a set does not care which answers first).
    await Promise.all(chunks.map(async (chunk) => {
      const [proj, won] = await Promise.all([
        everyRow((from, to) => supabase.from('projects').select('customer_id').eq('org_id', profile.org_id).in('customer_id', chunk).order('id').range(from, to)),
        everyRow((from, to) => supabase.from('opportunities').select('customer_id').eq('org_id', profile.org_id).eq('status', 'won').in('customer_id', chunk).order('id').range(from, to)),
      ])
      // Unknown who has bought = say the list failed, never show buyers as prospects.
      if (proj.failed || won.failed) listFailed = true
      for (const r of [...proj.rows, ...won.rows]) if (r.customer_id) buyers.add(r.customer_id)
    }))
    customers = (data ?? []).map((c) => ({ ...c, bought: buyers.has(c.id as string) }))
  }

  // Work category on each row (its own read: a missing column can never blank the list) and the company's list for the filter.
  // Rows open the Customer File where it is the company's customer page; the roof-linking tools (Link / Create from a
  // project or job, Backfill) belong to companies that price from a roof, and Backfill shows only when something is unlinked.
  const orgProfile = await orgProfilePromise
  const fileDefault = customerFileDefaultFor(profile.role, orgProfile.id)
  const linkTools = orgProfile.features.squaresPricing
  // Service and builder companies: when each customer was last called / texted / emailed / visited, from the contact log
  // (a builder is a customer). A company with neither switch on sees its list unchanged.
  const showLastContact = orgProfile.features.servicePlans || orgProfile.features.projectTools
  const listedIds = customers.map((c) => c.id as string)
  const [categoryById, categories, { plansAccess, planIds }, unlinked, last, timeZone, unpaid] = await Promise.all([
    loadCustomerCategories(adminForCategories, profile.org_id, listedIds),
    orgCategoriesPromise,
    plansPromise,
    profile.role === 'admin' && linkTools
      ? Promise.all([
          adminForCategories.from('projects').select('id', { count: 'exact', head: true }).eq('org_id', profile.org_id).is('customer_id', null),
          adminForCategories.from('production_jobs').select('id', { count: 'exact', head: true }).eq('org_id', profile.org_id).is('customer_id', null),
        ]).then(([p, j]) => (p.count ?? 0) + (j.count ?? 0))
      : Promise.resolve(0),
    showLastContact ? loadLastContacts(adminForCategories, profile.org_id, profile.id, listedIds) : Promise.resolve(null),
    timeZonePromise,
    unpaidPromise,
  ])
  customers = customers.map((c) => ({ ...c, category: categoryById.get(c.id as string) ?? null }))

  // Plans in use but unreadable: someone who only has a plan would show as a prospect.
  if (plansAccess?.feature && !planIds) listFailed = true
  const showRecurring = !!planIds && plansAccess?.view === true
  if (planIds) {
    customers = customers.map((c) => ({
      ...c,
      bought: c.bought || planIds.onPlan.has(c.id as string),
      ...(showRecurring ? { recurring: planIds.recurring.has(c.id as string) } : {}),
    }))
  }

  if (last) customers = customers.map((c) => ({ ...c, last_contact: last.get(c.id as string) ?? null }))

  // Number tiles: counts of the rows above (so they agree with the list), plus how many of THESE customers owe on a sent invoice —
  // only for someone who may see invoice amounts. Same loader as Today's unpaid-invoices card, intersected with the rows on screen,
  // so a rep or a category-limited viewer never counts anyone outside their own list.
  const monthStartIso = getDateRangeForTimeFrame('month', timeZone).start.toISOString()
  let owing: number | null | undefined
  let owingCapped = false
  if (unpaid !== undefined) {
    const onScreen = new Set(customers.map((c) => c.id as string))
    owingCapped = !!unpaid?.capped
    owing = unpaid ? new Set(unpaid.rows.filter((r) => onScreen.has(r.customerId)).map((r) => r.customerId)).size : null
  }
  const tiles = customerTiles(customers, { recurringOn: showRecurring, monthStartIso, owing, owingCapped })
  // What each tile filters on, per row. Balances only when `unpaid` was read at all, which is only for someone who may see them.
  const owesBy = new Map<string, number>()
  for (const r of unpaid?.rows ?? []) owesBy.set(r.customerId, (owesBy.get(r.customerId) ?? 0) + r.balanceCents)
  customers = customers.map((c) => ({ ...c, is_new: !!c.created_at && Date.parse(c.created_at) >= Date.parse(monthStartIso), ...(owesBy.has(c.id) ? { owes_cents: owesBy.get(c.id) } : {}) }))

  return (
    <PageShell width="list">
      <CustomersPageClient
        listFailed={listFailed}
        customers={customers}
        categories={categories}
        showRecurring={showRecurring}
        query={query}
        isAdmin={profile.role === 'admin' && unlinked > 0}
        customerFile={fileDefault}
        showLinkTools={linkTools}
        showLastContact={showLastContact}
        tiles={tiles}
        view={customerViewFromParam(searchParams?.view)}
        wonWindow={wonWindow}
        areaName={areaName}
        canStart={!rep}
      />
    </PageShell>
  )
}
