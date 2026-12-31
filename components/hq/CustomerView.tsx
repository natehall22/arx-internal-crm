import HqShell, { NotSetUp } from '@/components/hq/HqShell'
import { AskDone, CopyAsk, DetailsForm, NoteForm, SetupSteps } from '@/components/hq/CustomerForms'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import type { SupportFacts } from '@/lib/hq/facts'
import { dayLabel, priceLabel, type SetupDays } from '@/lib/hq/rules'
import type { HqCustomer, HqNote } from '@/lib/hq/store'
import { PRODUCT_NAME } from '@/lib/product'
import { DEFAULT_TIMEZONE, ymdInZone } from '@/lib/timezone'

const NO_STEPS: SetupDays = { moved_on: null, set_up_on: null, trained_on: null, first_bill_on: null }
const KIND = { call: 'Check-in call', note: 'Note', ask: 'They asked for', change: 'Changed' } as const
const onDay = (iso: string) => dayLabel(ymdInZone(new Date(iso), DEFAULT_TIMEZONE))

const askText = `Hi, could you turn on support access so we can help? In your CRM go to Settings, then Support access, and pick how long. You can end it any time, and you see everything we do.\n\nThe ${PRODUCT_NAME} team`

function Box({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3 text-ink">{children}</CardContent>
    </Card>
  )
}

/** One customer: what needs us, plan, setup, calls, what they asked for, contact, and the support door. */
export default function CustomerView({ customer: c, notes, support, ready, today, crms }: { customer: HqCustomer; notes: HqNote[]; support: SupportFacts | null; ready: boolean; today: string; crms: Array<{ orgId: string; name: string }> }) {
  const { facts, account } = c
  const asks = notes.filter((n) => n.kind === 'ask' && !n.done_at)
  const past = notes.filter((n) => !(n.kind === 'ask' && !n.done_at))
  return (
    <HqShell at="home">
      <PageHeader title={c.name} back={{ href: '/hq', label: 'Customers' }} className="pb-0" />
      {facts?.url ? <a href={facts.url} className="-mt-4 inline-flex min-h-tap items-center self-start break-all text-ui-base text-ink underline">{facts.address}</a> : null}
      {ready ? null : <NotSetUp />}
      {c.flags.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {c.flags.map((f) => <li key={f.kind}><Badge tone={f.kind === 'call' ? 'warning' : 'danger'} className="text-ui-base">{f.text}</Badge></li>)}
        </ul>
      ) : null}

      <div className="grid items-start grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-5">
          <Box title="Calls and notes">
            <p className="text-ui-base">Next check-in call: <strong>{c.nextCallOn ? dayLabel(c.nextCallOn) : 'add a start date first'}</strong></p>
            <NoteForm customerKey={c.key} today={today} locked={!ready} />
            {past.length > 0 ? (
              <ul className="divide-y divide-surface-line border-t border-surface-line">
                {past.map((n) => (
                  <li key={n.id} className="flex items-start justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="text-ui-sm">{KIND[n.kind]} · {dayLabel(n.happened_on)} · {n.created_by}{n.done_at ? ` · Done ${onDay(n.done_at)}` : ''}</p>
                      <p className="whitespace-pre-wrap break-words text-ui-base">{n.body}</p>
                    </div>
                    {n.kind === 'ask' ? <AskDone customerKey={c.key} noteId={n.id} done /> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </Box>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          {asks.length > 0 ? (
            <Box title={`They asked for (${asks.length})`}>
              <ul className="divide-y divide-surface-line">
                {asks.map((n) => (
                  <li key={n.id} className="flex items-start justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="whitespace-pre-wrap break-words text-ui-base font-medium">{n.body}</p>
                      <p className="text-ui-sm">{dayLabel(n.happened_on)} · {n.created_by}</p>
                    </div>
                    <AskDone customerKey={c.key} noteId={n.id} done={false} />
                  </li>
                ))}
              </ul>
            </Box>
          ) : null}

          <Box title="Setup"><SetupSteps customerKey={c.key} steps={account ?? NO_STEPS} today={today} locked={!ready} /></Box>

          <Box title="Plan">
            <p className="text-ui-lg font-semibold">{facts?.plan ?? 'CRM not made yet'} · {priceLabel(account?.price_cents ?? null)}</p>
            {facts ? (
              <>
                <p>{facts.people} {facts.people === 1 ? 'person' : 'people'}, {facts.peopleLately} used it this week. {facts.lastUsedAt ? `Last used ${onDay(facts.lastUsedAt)}.` : 'Nobody has used it yet.'}</p>
                <p>Add-ons: {facts.addOns.length ? facts.addOns.join(', ') : 'none'}</p>
                <details>
                  <summary className="min-h-tap cursor-pointer py-2.5 font-semibold underline">Parts they have on ({facts.partsOn.length})</summary>
                  <ul className="list-disc pl-5">{facts.partsOn.map((p) => <li key={p}>{p}</li>)}</ul>
                </details>
              </>
            ) : null}
          </Box>

          <Box title="Price, start date and contact">
            <DetailsForm
              customerKey={c.key}
              locked={!ready}
              saved={{ price: account?.price_cents == null ? '' : String(account.price_cents / 100), start_date: account?.start_date ?? '', contact_name: account?.contact_name ?? '', contact_email: account?.contact_email ?? '', contact_phone: account?.contact_phone ?? '' }}
              crms={facts ? null : crms}
            />
          </Box>

          {support ? (
            <Box title="Support access">
              <p>{support.on ? <><strong>On.</strong> {support.until ? `They let us in until ${onDay(support.until)}.` : 'Always on for this company.'}</> : <><strong>Off.</strong> We can&rsquo;t see inside their CRM until they turn it on.</>}</p>
              {support.on && support.door ? <a href={support.door} className={buttonVariants({ variant: 'secondary', className: 'self-start' })}>Go to Support</a> : null}
              {support.on ? null : <CopyAsk text={askText} />}
              <p>{support.visits.length ? `Our last visits: ${support.visits.map(onDay).join(', ')}` : 'We have not been in their CRM.'}</p>
            </Box>
          ) : null}
        </div>
      </div>
    </HqShell>
  )
}
