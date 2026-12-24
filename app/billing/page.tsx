export const dynamic = 'force-dynamic'

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { PageShell } from '@/components/ui/page-shell'
import { PageHeader } from '@/components/ui/page-header'
import { StatTiles } from '@/components/ui/stat-tiles'
import NewInvoiceButton from '@/components/billing/NewInvoiceButton'
import HoursToBill from '@/components/billing/HoursToBill'
import ReadyToBill from '@/components/billing/ReadyToBill'
import { requireAuth } from '@/lib/auth'
import { UNLIMITED_SCOPE, filterByCustomerScope, filterJobOrCustomerRows, recordScopeOf, type CategoryScope } from '@/lib/category-scope'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { resolveHourlyAccess } from '@/lib/hourly-billing-access'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import AllInvoices from '@/components/billing/AllInvoices'
import DoorCollections from '@/components/billing/DoorCollections'
import { loadPendingCollections } from '@/lib/visit-collections-db'
import { loadUnpaidInvoicesQueue, unpaidInvoicesFailedQueue } from '@/lib/today'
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
 * Money → Billing: the one home for billing work. Unpaid invoices (job and service, the same list as the Today card), All invoices (search, filters, CSV),
 * Ready to bill (service plans on) and Hours to bill (hourly billing on). Anyone who records money (money:record) sees it.
 */
export default async function BillingPage({ searchParams }: { searchParams?: { view?: string; show?: string } }) {
  const { profile, authUser } = await requireAuth()
  const admin = createServiceClient()
  if (!(await callerCanAccessJobBilling(admin, profile))) redirect('/dashboard')

  const [servicePlans, hourly] = await Promise.all([isOrgFeatureOn(profile.org_id, 'servicePlans'), resolveHourlyAccess(admin, profile)])
  const view = searchParams?.view === 'ready' && servicePlans ? 'ready' : searchParams?.view === 'door' && servicePlans ? 'door' : searchParams?.view === 'hours' && hourly.bill ? 'hours' : searchParams?.view === 'all' ? 'all' : 'unpaid'
  // A closer who records money bills only their own customers and jobs (lib/closer-scope.ts); nobody else's lists change here.
  const { own } = recordScopeOf(profile)
  const mine: CategoryScope = own ? { limited: false, own } : UNLIMITED_SCOPE
  const door = servicePlans ? await loadPendingCollections(admin, profile.org_id).then((rows) => filterByCustomerScope(admin, profile.org_id, mine, rows, (c) => c.customerId)).catch(() => []) : []
  // The number tiles above the tabs: the same unpaid list as Today's card and the Unpaid tab (read once, handed to both), Ready to bill
  // (service plans on) and the Revenue report's billed total (only with reports:financials, as on Today). Amounts need money:record,
  // which this page already requires. A number that cannot load is a dash.
  const perms = await resolveEffectivePermissionNames(admin, authUser.id, profile)
  const now = new Date()
  const [unpaidRead, ready, billed, canNew, tz] = await Promise.all([
    loadUnpaidInvoices(admin, profile.org_id).then(async (u) => (u && own ? { ...u, rows: await filterJobOrCustomerRows(admin, profile.org_id, mine, u.rows, (i) => ({ jobId: i.jobId, customerId: i.customerId })) } : u)).catch((e) => { console.error('billing: unpaid invoices failed', e); return undefined }),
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
  const unpaid = view === 'unpaid'
    ? unpaidRead === undefined
      ? unpaidInvoicesFailedQueue()
      : await loadUnpaidInvoicesQueue(admin, profile.org_id, now, { money: true, cap: 200, loaded: unpaidRead })
    : null

  const tab = (active: boolean) => `look-chip ${active ? 'look-chip-on ' : ''}inline-flex min-h-tap items-center rounded-ui px-4 text-ui-sm font-semibold ${active ? 'bg-brand-700 text-white' : 'border border-surface-line bg-surface text-ink'}`
  return (
    <PageShell width="list">
      <PageHeader title="Money" primary={canNew ? <NewInvoiceButton /> : undefined} className="pb-0" />
      <section aria-label="Money at a glance"><StatTiles tiles={tiles} /></section>
      <nav aria-label="Billing views" className="flex flex-wrap gap-2">
        <Link href="/billing" className={tab(view === 'unpaid')} aria-current={view === 'unpaid' ? 'page' : undefined}>Unpaid invoices</Link>
        <Link href="/billing?view=all" className={tab(view === 'all')} aria-current={view === 'all' ? 'page' : undefined}>All invoices</Link>
        {servicePlans ? <Link href="/billing?view=ready" className={tab(view === 'ready')} aria-current={view === 'ready' ? 'page' : undefined}>Ready to bill</Link> : null}
        {servicePlans ? <Link href="/billing?view=door" className={tab(view === 'door')} aria-current={view === 'door' ? 'page' : undefined}>At the door{door.length > 0 ? ` (${door.length})` : ''}</Link> : null}
        {hourly.bill ? <Link href="/billing?view=hours" className={tab(view === 'hours')} aria-current={view === 'hours' ? 'page' : undefined}>Hours to bill</Link> : null}
      </nav>
      {view === 'all' ? (
        <section>
          <h2 className="mb-3 text-ui-lg font-semibold text-ink">All invoices</h2>
          <AllInvoices show={searchParams?.show === 'overdue' ? 'overdue' : undefined} />
        </section>
      ) : view === 'door' ? (
        <section className="max-w-3xl">
          <h2 className="mb-3 text-ui-lg font-semibold text-ink">Cash and checks to confirm</h2>
          <DoorCollections rows={door} />
        </section>
      ) : view === 'ready' ? <ReadyToBill /> : view === 'hours' ? <HoursToBill /> : (
        <section>
          <h2 className="mb-3 text-ui-lg font-semibold text-ink">{unpaid?.title ?? 'Unpaid invoices'}{unpaid && unpaid.count > 0 ? ` (${unpaid.count})` : ''}</h2>
          {unpaid && unpaid.items.length > 0 ? (
            <ul className="overflow-hidden rounded-ui border border-surface-line bg-surface">
              {unpaid.items.map((i) => (
                <li key={i.id} className="border-b border-surface-line last:border-b-0">
                  <Link href={i.href} className="flex min-h-tap flex-col justify-center gap-x-6 px-4 py-3 hover:bg-inset lg:flex-row lg:items-center lg:justify-between">
                    <span className="min-w-0 text-ui-base font-semibold text-ink">{i.title}</span>
                    <span className="text-ui-sm text-ink lg:shrink-0 lg:text-right">{[i.ref, i.detail].filter(Boolean).join(' · ')}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-ui border border-surface-line bg-surface px-4 py-6 text-ui-base text-ink">{unpaid?.empty ?? 'No unpaid invoices.'}</p>
          )}
        </section>
      )}
    </PageShell>
  )
}
