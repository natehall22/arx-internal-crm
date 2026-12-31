import Link from 'next/link'

import HqShell, { NotSetUp } from '@/components/hq/HqShell'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { ListCard, ListRow } from '@/components/ui/list'
import { PageHeader } from '@/components/ui/page-header'
import type { TintName } from '@/lib/company-look'
import { dayLabel, priceLabel, type Flag } from '@/lib/hq/rules'
import type { HqCustomer } from '@/lib/hq/store'
import type { StatusTone } from '@/lib/status'

/** One word, one color per kind of thing that needs us: gold = waiting on us, rose = something is wrong. */
export const FLAG_LOOK: Record<Flag['kind'], { label: string; tone: StatusTone; tint: TintName }> = {
  call: { label: 'Call', tone: 'warning', tint: 'gold' },
  bill: { label: 'Bill', tone: 'warning', tint: 'gold' },
  setup: { label: 'Stuck', tone: 'danger', tint: 'rose' },
  quiet: { label: 'Quiet', tone: 'danger', tint: 'rose' },
}

function Need({ href, tint, tone, label, title, text }: { href: string; tint: TintName; tone: StatusTone; label: string; title: string; text: string }) {
  return (
    <li>
      <Link href={href} className="block h-full rounded-card">
        <Card data-tint={tint} className="flex h-full flex-col items-start gap-1.5 p-4">
          <Badge tone={tone}>{label}</Badge>
          <span className="break-words text-ui-lg font-semibold text-ink">{title}</span>
          <span className="text-ui-base text-ink">{text}</span>
        </Card>
      </Link>
    </li>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-ui-sm text-ink">{label}</dt>
      <dd className="break-words text-ui-base font-semibold text-ink">{children}</dd>
    </div>
  )
}

function CustomerCard({ c }: { c: HqCustomer }) {
  return (
    <li>
      <Link href={`/hq/customers/${c.key}`} className="block h-full rounded-card">
        <Card data-tint="none" className="flex h-full flex-col gap-3 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 basis-40">
              <p className="break-words text-ui-lg font-semibold text-ink">{c.name}</p>
              {c.facts?.address ? <p className="break-all text-ui-sm text-ink">{c.facts.address}</p> : null}
            </div>
            <span className="flex flex-wrap gap-1.5">
              {c.flags.map((f) => <Badge key={f.kind} tone={FLAG_LOOK[f.kind].tone}>{FLAG_LOOK[f.kind].label}</Badge>)}
              {c.flags.length > 0 || !c.account ? null : c.setup !== 'Done' ? <Badge tone="info">Setting up</Badge> : c.account.start_date && c.facts ? <Badge tone="success">All good</Badge> : null}
              {c.openAsks > 0 ? <Badge tone="info">{c.openAsks} asked for</Badge> : null}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <Fact label="Plan">{c.facts?.plan ?? 'Not chosen yet'}</Fact>
            <Fact label="Price">{priceLabel(c.account?.price_cents ?? null)}</Fact>
            <Fact label="Setup">{c.setup}</Fact>
            <Fact label="Started">{c.account?.start_date ? dayLabel(c.account.start_date) : 'No date yet'}</Fact>
            <Fact label="Used it this week">{c.facts ? `${c.facts.peopleLately} of ${c.facts.people}` : 'CRM not made yet'}</Fact>
            <Fact label="Next call">{c.nextCallOn ? dayLabel(c.nextCallOn) : 'Needs a start date'}</Fact>
          </dl>
        </Card>
      </Link>
    </li>
  )
}

/** HQ's home: what needs one of us today, then every customer, then the ones who left. */
export default function HomeView({ customers, ready, newPeople, day }: { customers: HqCustomer[]; ready: boolean; newPeople: number; day: string }) {
  const now = customers.filter((c) => !c.account?.ended_on)
  const past = customers.filter((c) => c.account?.ended_on)
  const needs = now.flatMap((c) => c.flags.map((f) => ({ c, f })))
  const count = needs.length + (newPeople > 0 ? 1 : 0)
  return (
    <HqShell at="home" newPeople={newPeople}>
      {ready ? null : <NotSetUp />}
      <section aria-label="Today">
        <PageHeader title="Today" meta={<span className="text-ui-base text-ink">{dayLabel(day)}{count === 0 ? '' : count === 1 ? ' · 1 thing needs you' : ` · ${count} things need you`}</span>} />
        {count === 0 ? (
          <Card data-tint="sage" className="p-4 text-ui-lg font-semibold text-ink">Nothing needs you today.</Card>
        ) : (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {newPeople > 0 ? <Need href="/hq/people" tint="blue" tone="info" label="New" title={newPeople === 1 ? '1 new person' : `${newPeople} new people`} text="Asked about the CRM" /> : null}
            {needs.map(({ c, f }) => <Need key={`${c.key}-${f.kind}`} href={`/hq/customers/${c.key}`} tint={FLAG_LOOK[f.kind].tint} tone={FLAG_LOOK[f.kind].tone} label={FLAG_LOOK[f.kind].label} title={c.name} text={f.text} />)}
          </ul>
        )}
      </section>

      <section aria-labelledby="hq-customers" className="flex flex-col gap-3">
        <h2 id="hq-customers" className="look-ink-text text-ui-section font-semibold text-ink">Customers ({now.length})</h2>
        {now.length === 0 ? <Card data-tint="none" className="p-4 text-ui-base text-ink">No customers yet</Card> : null}
        <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">{now.map((c) => <CustomerCard key={c.key} c={c} />)}</ul>
      </section>

      {past.length > 0 ? (
        <section aria-labelledby="hq-past" className="flex flex-col gap-3">
          <h2 id="hq-past" className="look-ink-text text-ui-section font-semibold text-ink">Past customers ({past.length})</h2>
          <ListCard data-tint="none">
            {past.map((c) => (
              <ListRow key={c.key} title={<Link href={`/hq/customers/${c.key}`} className="inline-flex min-h-tap items-center underline">{c.name}</Link>}>
                <span className="text-ui-base">Until {dayLabel(c.account!.ended_on!)}</span>
              </ListRow>
            ))}
          </ListCard>
        </section>
      ) : null}
    </HqShell>
  )
}
