export const dynamic = 'force-dynamic'

import { redirect } from 'next/navigation'

import BillingView from '@/components/billing/BillingView'

import { requireAuth } from '@/lib/auth'
import { UNLIMITED_SCOPE, filterByCustomerScope, filterJobOrCustomerRows, recordScopeOf, type CategoryScope } from '@/lib/category-scope'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { resolveHourlyAccess } from '@/lib/hourly-billing-access'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadPendingCollections } from '@/lib/visit-collections-db'
import { loadReadyToBill, loadUnpaidInvoices } from '@/lib/service-billing-db'
import { canBillService } from '@/lib/service-billing-access'
import { hasFinancials } from '@/lib/financials-access'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { loadBilledLast7Days } from '@/lib/billed-recent'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { ymdInZone } from '@/lib/service-plans'
import { moneyTiles, unpaidTotals } from '@/lib/billing-tiles'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Money → Billing: the one home for billing work. Unpaid invoices (job and service), All invoices (search, filters, CSV),
 * Ready to bill (service plans on) and Hours to bill (hourly billing on). Anyone who records money (money:record) sees it.
 */
export default async function BillingPage({ searchParams }: { searchParams?: { view?: string; show?: string } }) {
  const { profile, authUser } = await requireAuth()
  const admin = createServiceClient()
  if (!(await callerCanAccessJobBilling(admin, profile))) redirect('/dashboard')

  const [servicePlans, hourly] = await Promise.all([isOrgFeatureOn(profile.org_id, 'servicePlans'), resolveHourlyAccess(admin, profile)])
  const view = searchParams?.view === 'ready' && servicePlans ? 'ready' as const : searchParams?.view === 'door' && servicePlans ? 'door' as const : searchParams?.view === 'hours' && hourly.bill ? 'hours' as const : searchParams?.view === 'all' ? 'all' as const : 'unpaid' as const
  // A closer who records money bills only their own customers and jobs (lib/closer-scope.ts); nobody else's lists change here.
  const { own } = recordScopeOf(profile)
  const mine: CategoryScope = own ? { limited: false, own } : UNLIMITED_SCOPE
  const door = servicePlans ? await loadPendingCollections(admin, profile.org_id).then((rows) => filterByCustomerScope(admin, profile.org_id, mine, rows, (c) => c.customerId)).catch(() => []) : []
  // The number tiles above the tabs: the same unpaid invoices as Today's card and the Unpaid tab, Ready to bill
  // (service plans on) and the Revenue report's billed total (only with reports:financials, as on Today). Amounts need money:record,
  // which this page already requires. A number that cannot load is a dash.
  const perms = await resolveEffectivePermissionNames(admin, authUser.id, profile)
  const now = new Date()
  const [unpaidRead, ready, billed, canNew, tz] = await Promise.all([
    loadUnpaidInvoices(admin, profile.org_id).then(async (u) => (u ? { ...u, rows: await filterJobOrCustomerRows(admin, profile.org_id, recordScopeOf(profile), u.rows, (i) => ({ jobId: i.jobId, customerId: i.customerId || null })) } : u)).catch((e) => { console.error('billing: unpaid invoices failed', e); return undefined }),
    servicePlans ? loadReadyToBill(admin, profile.org_id, { scope: mine }).catch(() => null) : Promise.resolve(undefined),
    hasFinancials(perms) && !own ? loadBilledLast7Days(admin, profile) : Promise.resolve(undefined),
    canBillService(admin, profile).then((c) => c.bill).catch(() => false),
    loadOrgTimeZone(admin, profile.org_id),
  ])
  const today = ymdInZone(now, tz)
  const tiles = moneyTiles({
    unpaid: unpaidRead ? unpaidTotals(unpaidRead.rows, today) : null,
    unpaidCapped: !!unpaidRead?.capped,
    readyToBill: ready === undefined ? undefined : ready && ready.ready ? ready.units.length : null,
    billed7dCents: billed === undefined ? undefined : billed === null ? null : Math.round(billed * 100),
  })
  // The old Overdue link (?view=all&show=overdue) lands on the Unpaid tab's overdue view too.
  const overdue = searchParams?.show === 'overdue'
  return (
    <BillingView view={overdue && view === 'all' ? 'unpaid' : view} overdue={overdue} tiles={tiles} canNew={canNew} servicePlans={servicePlans} hoursOn={hourly.bill} door={door} />
  )
}
