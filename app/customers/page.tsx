import { requireAuth } from '@/lib/auth'
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { PageShell } from '@/components/ui/page-shell'
import CustomersPageClient from '@/components/customers/CustomersPageClient'
import NewCustomerPlan from '@/components/service-plans/NewCustomerPlan'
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

export default async function CustomersPage({
  searchParams,
}: {
  searchParams?: { q?: string; view?: string; won?: string }
}) {
  const { profile, authUser } = await requireAuth()
  const supabase = createClient()
  const customerPermissions = await resolveEffectivePermissionNames(createServiceClient(), authUser.id, profile)
  if (!canAccessCustomerRecordsFromPermissionNames(customerPermissions)) {
    notFound()
  }

  const query = String(searchParams?.q ?? '').trim()
  const rep = isRepLikeCustomerRecordRole(profile.role)

  let customers: any[] = []
  let wonWindow: 'won_week' | 'won_prev' | null = null
  if (rep) {
    // Reps only see customers from their own projects
    const { data: projectRows } = await supabase
      .from('projects')
      .select('customer_id')
      .eq('org_id', profile.org_id)
      .eq('owner_user_id', profile.id)
      .not('customer_id', 'is', null)
    const customerIds = Array.from(new Set((projectRows || []).map((row) => row.customer_id)))
    if (customerIds.length > 0) {
      const { data } = await applyCategoryScope(supabase.from('customers').select('id, name, phone, email, address_text, created_at').in('id', customerIds), categoryScopeOf(profile)).order('created_at', { ascending: false }).limit(1000)
      customers = (data ?? []).map((c) => ({ ...c, bought: true }))
    }
  } else {
    // Non-reps: the org's customers, newest first. The table filters (Customers / Prospects) and searches the loaded rows.
    let customerQuery = supabase.from('customers').select('id, name, phone, email, address_text, created_at').eq('org_id', profile.org_id)
    // A ?q= link searches the whole customer list on the server (the table's own search only covers what is loaded).
    if (query) customerQuery = customerQuery.or(`name.ilike.%${query}%,email.ilike.%${query}%,phone.ilike.%${query}%,address_text.ilike.%${query}%`)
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
            const { data: opps } = await scopeAdmin.from('opportunities').select('customer_id').eq('org_id', profile.org_id).in('id', dealIds.slice(i, i + 400))
            for (const o of opps ?? []) if (o.customer_id) custIds.add(o.customer_id as string)
          }
          wonWindow = won
          customerQuery = customerQuery.in('id', custIds.size ? Array.from(custIds) : ['00000000-0000-0000-0000-000000000000'])
        }
      }
    }
    const { data } = await customerQuery.order('created_at', { ascending: false }).limit(3000)
    const ids = (data ?? []).map((c) => c.id as string)
    // Who has bought (a project or a won deal): asked only for the customers on screen, so no row cap can mislabel anyone.
    const buyers = new Set<string>()
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400)
      const [proj, won] = await Promise.all([
        supabase.from('projects').select('customer_id').eq('org_id', profile.org_id).in('customer_id', chunk),
        supabase.from('opportunities').select('customer_id').eq('org_id', profile.org_id).eq('status', 'won').in('customer_id', chunk),
      ])
      for (const r of [...(proj.data ?? []), ...(won.data ?? [])]) if (r.customer_id) buyers.add(r.customer_id as string)
    }
    customers = (data ?? []).map((c) => ({ ...c, bought: buyers.has(c.id as string) }))
  }

  // Work category on each row (its own read: a missing column can never blank the list) and the company's list for the filter.
  const adminForCategories = createServiceClient()
  const [categoryById, categories] = await Promise.all([
    loadCustomerCategories(adminForCategories, profile.org_id, customers.map((c) => c.id as string)),
    loadOrgCategories(adminForCategories, profile.org_id),
  ])
  customers = customers.map((c) => ({ ...c, category: categoryById.get(c.id as string) ?? null }))

  // Service plans on: anyone with a plan (any status) has bought — a "New customer + plan" has no project or won deal.
  // Recurring / One-time (active plan or not) only for viewers who may see plans.
  const plansAccess = rep ? null : await resolveServicePlanAccess(adminForCategories, authUser.id, profile).catch(() => null)
  const planIds = plansAccess?.feature ? await loadPlanCustomerIds(adminForCategories, profile.org_id).catch(() => null) : null
  const showRecurring = !!planIds && plansAccess?.view === true
  if (planIds) {
    customers = customers.map((c) => ({
      ...c,
      bought: c.bought || planIds.onPlan.has(c.id as string),
      ...(showRecurring ? { recurring: planIds.recurring.has(c.id as string) } : {}),
    }))
  }

  // Rows open the Customer File where it is the company's customer page; the roof-linking tools (Link / Create from a
  // project or job, Backfill) belong to companies that price from a roof, and Backfill shows only when something is unlinked.
  const orgProfile = await loadOrgProfile(adminForCategories, profile.org_id)
  const fileDefault = customerFileDefaultFor(profile.role, orgProfile.id)
  const linkTools = orgProfile.features.squaresPricing
  let unlinked = 0
  if (profile.role === 'admin' && linkTools) {
    const [p, j] = await Promise.all([
      adminForCategories.from('projects').select('id', { count: 'exact', head: true }).eq('org_id', profile.org_id).is('customer_id', null),
      adminForCategories.from('production_jobs').select('id', { count: 'exact', head: true }).eq('org_id', profile.org_id).is('customer_id', null),
    ])
    unlinked = (p.count ?? 0) + (j.count ?? 0)
  }

  // Service and builder companies: when each customer was last called / texted / emailed / visited, from the contact log
  // (a builder is a customer). A company with neither switch on sees its list unchanged.
  const showLastContact = orgProfile.features.servicePlans || orgProfile.features.projectTools
  if (showLastContact) {
    const last = await loadLastContacts(adminForCategories, profile.org_id, profile.id, customers.map((c) => c.id as string))
    customers = customers.map((c) => ({ ...c, last_contact: last.get(c.id as string) ?? null }))
  }

  // Number tiles: counts of the rows above (so they agree with the list), plus how many of THESE customers owe on a sent invoice —
  // only for someone who may see invoice amounts. Same loader as Today's unpaid-invoices card, intersected with the rows on screen,
  // so a rep or a category-limited viewer never counts anyone outside their own list.
  const CUSTOMER_ROW_CAP = 3000
  const monthStartIso = getDateRangeForTimeFrame('month', await loadOrgTimeZone(adminForCategories, profile.org_id)).start.toISOString()
  let owing: number | null | undefined
  let owingCapped = false
  if (!rep && (await canSeeInvoiceMoney(adminForCategories, profile, customerPermissions).catch(() => false))) {
    const unpaid = await loadUnpaidInvoices(adminForCategories, profile.org_id).catch((e) => { console.error('customers: unpaid invoices failed', e); return null })
    const onScreen = new Set(customers.map((c) => c.id as string))
    owingCapped = !!unpaid?.capped
    owing = unpaid ? new Set(unpaid.rows.filter((r) => onScreen.has(r.customerId)).map((r) => r.customerId)).size : null
  }
  const tiles = customerTiles(customers, { recurringOn: showRecurring, monthStartIso, owing, owingCapped, rowCap: query || rep ? null : CUSTOMER_ROW_CAP })

  return (
    <PageShell width="detail">
      <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}>
      <CustomersPageClient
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
        headerActions={!rep ? <NewCustomerPlan size="md" /> : null}
      />
      </MotionMemoryProvider>
    </PageShell>
  )
}
