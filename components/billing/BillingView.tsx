import Link from 'next/link'

import AllInvoices from '@/components/billing/AllInvoices'
import DoorCollections from '@/components/billing/DoorCollections'
import HoursToBill from '@/components/billing/HoursToBill'
import NewInvoiceButton from '@/components/billing/NewInvoiceButton'
import ReadyToBill from '@/components/billing/ReadyToBill'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { ComponentProps } from 'react'

export type BillingViewName = 'unpaid' | 'all' | 'ready' | 'door' | 'hours'

/** The whole Money page. Presentational: app/billing/page.tsx gates and loads, the dev harness renders it with fixtures. */
export default function BillingView({ view, overdue, tiles, canNew, servicePlans, hoursOn, door }: {
  view: BillingViewName
  /** Open the Unpaid tab on its overdue view (the Overdue tile). */
  overdue: boolean
  tiles: StatTile[]
  canNew: boolean
  servicePlans: boolean
  hoursOn: boolean
  door: ComponentProps<typeof DoorCollections>['rows']
}) {
  const tabs: Array<[BillingViewName, string]> = [['unpaid', 'Unpaid invoices'], ['all', 'All invoices']]
  if (servicePlans) tabs.push(['ready', 'Ready to bill'], ['door', door.length > 0 ? `At the door (${door.length})` : 'At the door'])
  if (hoursOn) tabs.push(['hours', 'Hours to bill'])
  return (
    <PageShell width="list">
      <PageHeader title="Money" primary={canNew ? <NewInvoiceButton /> : undefined} inline className="pb-0" />
      <section aria-label="Money at a glance"><StatTiles phoneRow tiles={tiles} /></section>
      <Tabs value={view} activationMode="manual">
        <TabsList aria-label="Billing views">
          {tabs.map(([v, label]) => (
            <TabsTrigger key={v} value={v} asChild>
              <Link href={v === 'unpaid' ? '/billing' : `/billing?view=${v}`} className="inline-flex items-center whitespace-nowrap">{label}</Link>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {view === 'unpaid' ? (
        <AllInvoices key="unpaid" show={overdue ? 'overdue' : 'unpaid'} />
      ) : view === 'all' ? (
        <AllInvoices key="all" />
      ) : view === 'door' ? (
        <section className="max-w-3xl">
          <h2 className="mb-3 text-ui-lg font-semibold text-ink">Cash and checks to confirm</h2>
          <DoorCollections rows={door} />
        </section>
      ) : view === 'ready' ? <ReadyToBill /> : <HoursToBill />}
    </PageShell>
  )
}
