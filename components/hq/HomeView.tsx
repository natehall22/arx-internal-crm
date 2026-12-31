import Link from 'next/link'

import HqShell, { NotSetUp } from '@/components/hq/HqShell'
import { Badge } from '@/components/ui/badge'
import { ListCard, ListRow } from '@/components/ui/list'
import { PageHeader } from '@/components/ui/page-header'
import { dayLabel, priceLabel } from '@/lib/hq/rules'
import type { HqCustomer } from '@/lib/hq/store'

const LABEL = { call: 'Call', setup: 'Stuck', quiet: 'Quiet' } as const
const TONE = { call: 'warning', setup: 'danger', quiet: 'danger' } as const

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-ui-sm text-ink">{label}</dt>
      <dd className="break-words text-ui-base font-medium text-ink">{children}</dd>
    </div>
  )
}

export const lately = (c: HqCustomer) => (c.facts ? `${c.facts.peopleLately} of ${c.facts.people}` : 'CRM not made yet')

/** HQ's home: what needs one of us today, then every customer. */
export default function HomeView({ customers, ready, newPeople, day }: { customers: HqCustomer[]; ready: boolean; newPeople: number; day: string }) {
  const needs = customers.flatMap((c) => c.flags.map((f) => ({ c, f })))
  return (
    <HqShell at="home" newPeople={newPeople}>
      {ready ? null : <NotSetUp />}
      <section aria-labelledby="hq-today">
        <PageHeader title={<span id="hq-today">Today</span>} eyebrow={dayLabel(day)} />
        {needs.length === 0 && newPeople === 0 ? (
          <p className="rounded-card border border-surface-line bg-surface p-4 text-ui-base text-ink">Nothing needs you today.</p>
        ) : (
          <ListCard>
            {newPeople > 0 ? (
              <ListRow leading={<Badge tone="info">New</Badge>} title={<Link href="/hq/people" className="inline-flex min-h-tap items-center underline">{newPeople === 1 ? '1 new person asked about the CRM' : `${newPeople} new people asked about the CRM`}</Link>} />
            ) : null}
            {needs.map(({ c, f }) => (
              <ListRow key={`${c.key}-${f.kind}`} leading={<Badge tone={TONE[f.kind]}>{LABEL[f.kind]}</Badge>} title={<Link href={`/hq/customers/${c.key}`} className="inline-flex min-h-tap items-center underline">{c.name}</Link>}>
                <span className="text-ui-base">{f.text}</span>
              </ListRow>
            ))}
          </ListCard>
        )}
      </section>

      <section aria-labelledby="hq-customers" className="flex flex-col gap-3">
        <h2 id="hq-customers" className="text-ui-section font-semibold text-ink">Customers ({customers.length})</h2>
        <ListCard>
          {customers.map((c) => (
            <ListRow key={c.key} title={<Link href={`/hq/customers/${c.key}`} className="inline-flex min-h-tap items-center text-ui-lg underline">{c.name}</Link>}>
              {c.facts?.address ? <span className="break-all text-ui-base">{c.facts.address}</span> : null}
              <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-6">
                <Fact label="Plan">{c.facts?.plan ?? 'Not chosen yet'}</Fact>
                <Fact label="Price">{c.account ? priceLabel(c.account.price_cents) : 'No price yet'}</Fact>
                <Fact label="Setup">{c.setup}</Fact>
                <Fact label="Started">{c.account?.start_date ? dayLabel(c.account.start_date) : 'No date yet'}</Fact>
                <Fact label="Used it this week">{lately(c)}</Fact>
                <Fact label="Next call">{c.nextCallOn ? dayLabel(c.nextCallOn) : 'Needs a start date'}</Fact>
              </dl>
              {c.openAsks > 0 ? <span className="mt-1 text-ui-base">{c.openAsks === 1 ? '1 thing they asked for' : `${c.openAsks} things they asked for`}</span> : null}
            </ListRow>
          ))}
          {customers.length === 0 ? <ListRow title="No customers yet" /> : null}
        </ListCard>
      </section>
    </HqShell>
  )
}
