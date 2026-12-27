'use client'

import Nav from '@/components/Nav'
import DesktopOnly from '@/components/customer-file/DesktopOnly'
import FileHeader from '@/components/customer-file/FileHeader'
import FileGrid from '@/components/customer-file/FileGrid'
import PhoneFold from '@/components/customer-file/PhoneFold'
import QuickActionBox from '@/components/customer-file/QuickActionBox'
import FileRecords from '@/components/customer-file/FileRecords'
import SectionToggle from '@/components/customer-file/SectionToggle'
import { FilesCard, MoneyCard, PeopleCard, PropertyCard } from '@/components/customer-file/SideCards'
import ThreadPanel from '@/components/customer-file/ThreadPanel'
import { ReminderDoneButton } from '@/components/reminders/ReminderDoneButton'
import { buildRecords, headerMoney, moneyOf } from '@/lib/customer-file/records'
import { FILE_SAMPLES, type FileSampleKind } from '@/e2e/customer-file-fixtures'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'

/** The Customer File composed from the real pieces with sample records (the real page is a server component). */
export default function FileSample({ kind }: { kind: FileSampleKind }) {
  const s = FILE_SAMPLES[kind]
  const { ctx } = s
  const base = `/c/${ctx.customer.id}/d/${ctx.deal.id}`
  const today = '2026-11-27'
  const service = s.see.money ? s.invoices.filter((v) => !v.job_id && v.status !== 'draft' && v.status !== 'void') : []
  const money = s.see.money && (s.jobs.length || service.length) ? moneyOf(s.jobs, s.payments, new Map()) : null
  for (const v of money ? service : []) {
    const owed = v.status === 'paid' ? 0 : v.total_cents ?? 0
    money!.invoices += 1
    money!.totalCents += v.total_cents ?? 0
    money!.owedCents += owed
    money!.paidCents += (v.total_cents ?? 0) - owed
  }
  const many = ctx.deals.length > 1 || s.jobs.some((j) => !j.opportunity_id)
  const rows = buildRecords({ markDeal: ctx.deals.length > 1 ? ctx.deal.id : null, customerId: ctx.customer.id, quotes: s.quotes, agreements: s.agreements, jobs: s.jobs, invoices: s.see.money ? s.invoices : [], paidJobs: money?.paidJobs, today, zone: DEFAULT_TIMEZONE, words: s.words, see: s.see, agreementHref: (a) => ({ href: a.pdf_url ?? base, action: a.pdf_url ? 'PDF' : 'Open' }) })
  return (
    <div className="min-h-screen bg-surface-subtle">
      {/* The real menu, as the layout renders it: without it every width reads 240px wider than staff see. */}
      <Nav />
      <FileHeader ctx={{ ...ctx, records: { quotes: s.quotes, agreements: s.agreements, jobs: s.jobs } } as never} money={headerMoney(money, s.invoices, today, many ? 'Owed, all work' : 'Owed')} lastContact={s.lastContact} canSendForSignature canEditCustomer />
      <div className="mx-auto max-w-7xl px-4 pb-28 pt-3 sm:pt-4 lg:pb-4">
        <main className="min-w-0">
          <FileGrid
            money={<MoneyCard money={money} failed={false} title={many || s.properties.length > 1 ? `All work for ${ctx.customer.name.split(' ')[0]}` : 'Money'} />}
            notes={<DesktopOnly><ThreadPanel customerId="c1" dealId="d2" variant="inline" pinnedAbove canSeeMoney={s.see.money} /></DesktopOnly>}
            more={
              <PhoneFold label="Property, people and files">
                <PropertyCard properties={s.properties} add={null} />
                <PeopleCard closerWord="Closer" closer={s.people.closer} setter={s.people.setter} />
                <FilesCard customerId={ctx.customer.id} docs={s.docs} allHref={`${base}?open=files#sec-files`} />
              </PhoneFold>
            }
          >
            {s.needs ? (
              <section aria-label="Needs doing" data-testid="needs-doing" className="rounded-card border border-surface-line bg-surface p-4 shadow-card">
                <h2 className="text-ui-lg font-semibold text-ink">Needs doing</h2>
                <ul><li className="flex flex-wrap items-center justify-between gap-2 py-2"><div><p className="text-ui-base font-semibold text-ink">{s.needs}</p><p className="text-ui-sm text-ink">Overdue · Mon, Nov 30</p></div><ReminderDoneButton id="r1" /></li></ul>
              </section>
            ) : null}
            <QuickActionBox remindTarget={{ customerId: ctx.customer.id }} canSendForm canNote />
            <FileRecords customerId={ctx.customer.id} billing={!!s.billing} rows={rows} zone={DEFAULT_TIMEZONE} add={s.newQuote ? { href: '/proposals/builder?opportunity_id=d2', label: `New ${s.words.quote.toLowerCase()}` } : null} empty="Nothing on file yet.">
              <div className="lg:hidden"><DesktopOnly below><ThreadPanel customerId="c1" dealId="d2" variant="latest" pinnedAbove canSeeMoney={s.see.money} /></DesktopOnly></div>
            </FileRecords>
            <SectionToggle base={base} tab="sales" title="Sales" summary={`${s.words.quote}s and agreements`} open={false} openSet={[]} />
            {s.see.jobs && s.jobs.length ? <SectionToggle base={base} tab="job" title={s.words.job} summary={`${s.words.job} ${s.jobs[0].job_number}`} open={false} openSet={[]} /> : null}
          </FileGrid>
        </main>
      </div>
    </div>
  )
}
