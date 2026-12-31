import HqShell, { NotSetUp } from '@/components/hq/HqShell'
import { AskDone, CopyAsk, CorrectNote, CrmLink, DetailsForm, EndCustomer, NoteForm, SetupSteps } from '@/components/hq/CustomerForms'
import { FLAG_LOOK } from '@/components/hq/HomeView'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import type { TintName } from '@/lib/company-look'
import type { SupportFacts } from '@/lib/hq/facts'
import { dayLabel, priceLabel, type SetupDays } from '@/lib/hq/rules'
import type { HqCustomer, HqNote } from '@/lib/hq/store'
import { PRODUCT_NAME } from '@/lib/product'
import { DEFAULT_TIMEZONE, ymdInZone } from '@/lib/timezone'

const NO_STEPS: SetupDays = { moved_on: null, set_up_on: null, trained_on: null, first_bill_on: null }
const KIND = { call: 'Check-in call', note: 'Note', ask: 'They asked for', change: 'Changed' } as const
const onDay = (iso: string) => dayLabel(ymdInZone(new Date(iso), DEFAULT_TIMEZONE))

const askText = `Hi, could you turn on support access so we can help? In your CRM go to Settings, then Support access, and pick how long. You can end it any time, and you see everything we do.\n\nThe ${PRODUCT_NAME} team`

function Box({ title, tint = 'none', children }: { title: string; tint?: TintName | 'none'; children: React.ReactNode }) {
  return (
    <Card data-tint={tint}>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3 text-ink">{children}</CardContent>
    </Card>
  )
}

/** One customer: what needs us, calls, what they asked for, plan, setup, contact, and the support door. */
export default function CustomerView({ customer: c, notes, support, ready, today, crms, newPeople }: { customer: HqCustomer; notes: HqNote[]; support: SupportFacts | null; ready: boolean; today: string; crms: Array<{ orgId: string; name: string }>; newPeople: number }) {
  const { facts, account } = c
  const asks = notes.filter((n) => n.kind === 'ask' && !n.done_at)
  const past = notes.filter((n) => !(n.kind === 'ask' && !n.done_at))
  const ended = account?.ended_on ?? null
  return (
    <HqShell at="home" newPeople={newPeople}>
      <PageHeader title={c.name} back={{ href: '/hq', label: 'Customers' }} meta={!facts ? <span className="text-ui-base text-ink">CRM not made yet</span> : facts.url ? <a href={facts.url} className="inline-flex min-h-tap items-center break-all text-ui-base text-ink underline">{facts.address}</a> : undefined} className="pb-0" />
      {ready ? null : <NotSetUp />}
      {ended ? (
        <Card data-tint="stone" className="flex flex-col gap-3 p-4">
          <p className="text-ui-lg font-semibold">No longer a customer since {dayLabel(ended)}</p>
          <EndCustomer cardKey={account!.id} name={c.name} endedOn={ended} today={today} locked={!ready} />
        </Card>
      ) : null}
      {c.flags.length > 0 ? (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {c.flags.map((f) => (
            <li key={f.kind}>
              <Card data-tint={FLAG_LOOK[f.kind].tint} className="flex h-full flex-wrap items-center gap-2 p-3">
                <Badge tone={FLAG_LOOK[f.kind].tone}>{FLAG_LOOK[f.kind].label}</Badge>
                <span className="text-ui-base font-semibold">{f.text}</span>
              </Card>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-5">
          {asks.length > 0 ? (
            <Box title={`They asked for (${asks.length})`} tint="gold">
              <ul className="divide-y divide-surface-line">
                {asks.map((n) => (
                  <li key={n.id} className="flex items-start justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="whitespace-pre-wrap break-words text-ui-base font-semibold">{n.body}</p>
                      <p className="text-ui-sm">{dayLabel(n.happened_on)} · {n.created_by}</p>
                    </div>
                    <span className="flex shrink-0 flex-col items-end">
                      <AskDone customerKey={account!.id} noteId={n.id} done={false} />
                      <CorrectNote customerKey={account!.id} note={n} today={today} />
                    </span>
                  </li>
                ))}
              </ul>
            </Box>
          ) : null}

          <Box title="Calls and notes">
            {ended ? null : (
              <p className="text-ui-base">Next check-in call: {c.nextCallOn ? <strong>{dayLabel(c.nextCallOn)}</strong> : <a href="#start-date" className="inline-flex min-h-tap items-center font-semibold underline">Add a start date first</a>}</p>
            )}
            <NoteForm customerKey={c.key} today={today} locked={!ready} />
            {past.length > 0 ? (
              <ul className="divide-y divide-surface-line border-t border-surface-line">
                {past.map((n) => (
                  <li key={n.id} className="flex items-start justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="text-ui-sm">{KIND[n.kind]} · {dayLabel(n.happened_on)} · {n.created_by}{n.done_at ? ` · Done ${onDay(n.done_at)}` : ''}</p>
                      <p className="whitespace-pre-wrap break-words text-ui-base">{n.body}</p>
                    </div>
                    {n.kind === 'change' ? null : (
                      <span className="flex shrink-0 flex-col items-end">
                        <CorrectNote customerKey={account!.id} note={n} today={today} />
                        {n.kind === 'ask' ? <AskDone customerKey={account!.id} noteId={n.id} done /> : null}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </Box>

          {support ? (
            <Box title="Support access" tint={support.on ? 'sage' : 'stone'}>
              {support.on === null ? <p><strong>Can&rsquo;t check right now.</strong> Open this page again in a minute.</p>
                : support.on ? <p><strong>On.</strong> {support.until ? `They let us in until ${onDay(support.until)}.` : 'Always on for this company.'}</p>
                  : <p><strong>Off.</strong> We can&rsquo;t see inside their CRM until they turn it on.</p>}
              {support.on ? support.door ? <a href={support.door} className={buttonVariants({ variant: 'secondary', className: 'self-start' })}>Go to Support</a> : <p>Can&rsquo;t find the Support screen right now.</p> : null}
              {support.on === false ? <CopyAsk text={askText} /> : null}
              <p>{support.visits === null ? 'Our visits: can’t check right now.' : support.visits.length ? `Our last visits: ${support.visits.map(onDay).join(', ')}` : 'We have not been in their CRM.'}</p>
            </Box>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Box title="Plan" tint="blue">
            <p className="text-ui-section font-semibold">{facts?.plan ?? 'Not chosen yet'} · {priceLabel(account?.price_cents ?? null)}</p>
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

          <Box title="Setup" tint={c.setup === 'Done' ? 'sage' : 'eucalyptus'}><SetupSteps customerKey={c.key} steps={account ?? NO_STEPS} alreadyOn={account?.already_on ?? null} today={today} locked={!ready} /></Box>

          <Box title="Price, start date and contact">
            <DetailsForm
              customerKey={c.key}
              locked={!ready}
              named={!facts}
              saved={{ name: account?.name ?? '', price: account?.price_cents == null ? '' : String(account.price_cents / 100), start_date: account?.start_date ?? '', contact_name: account?.contact_name ?? '', contact_email: account?.contact_email ?? '', contact_phone: account?.contact_phone ?? '' }}
            />
          </Box>

          {account ? <Box title="Their CRM"><CrmLink key={account.org_id ?? 'none'} cardId={account.id} name={c.name} crms={crms} tiedTo={account.org_id ? facts?.name ?? 'a company that is gone' : null} /></Box> : null}
          {ended ? null : <EndCustomer cardKey={account?.id ?? c.key} name={c.name} endedOn={null} today={today} locked={!ready} />}
        </div>
      </div>
    </HqShell>
  )
}
