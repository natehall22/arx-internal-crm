import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'

import { FoldedHash } from '@/components/customer-file/JobPartLinks'
import NeedsDoingStrip from '@/components/customer-file/NeedsDoingStrip'
import ActiveSectionWatcher from '@/components/customer-file/ActiveSectionWatcher'
import ScrollToSection from '@/components/customer-file/ScrollToSection'
import SectionToggle from '@/components/customer-file/SectionToggle'
import TabBody from '@/components/customer-file/TabBody'
import ThreadPanel from '@/components/customer-file/ThreadPanel'
import QuickActionBox from '@/components/customer-file/QuickActionBox'
import WhenSeen from '@/components/customer-file/WhenSeen'
import { Skeleton } from '@/components/ui'
import { isJobTab, JOB_TAB_LABELS, type JobTab } from '@/lib/job-tabs'
import { loadBuilderState } from '@/lib/customer-file/builder-state'
import { loadFileAbilities } from '@/lib/customer-file/abilities'
import { contractsLiveInSales, isFileTab, type FileTab } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'
import { loadFile } from '@/lib/customer-file/load'
import { currentStageSection, parseOpenParam, resolveOpen, savedSections, sectionTabs, surfaceOfSection, type SectionTab } from '@/lib/customer-file/sections'
import { agreementState, proposalCountLabel, quoteWaits, saleIsByApproval } from '@/lib/customer-file/stage'
import { formatDateShort, formatMoney } from '@/lib/format'
import { HeaderAddActions } from '@/components/customer-file/CustomerRecords'
import DesktopOnly from '@/components/customer-file/DesktopOnly'
import PhoneFold from '@/components/customer-file/PhoneFold'
import FileGrid from '@/components/customer-file/FileGrid'
import FileRecords from '@/components/customer-file/FileRecords'
import { loadFileMoneyOnce } from '@/lib/customer-file/header-money'
import { lastLinkSends } from '@/lib/quotes/last-sent'
import { FilesCard, MoneyCard, PeopleCard, PropertyCard } from '@/components/customer-file/SideCards'
import { resolveCustomerAccess, type CustomerAccess } from '@/lib/customer-file/customer-access'
import { loadDealPeople, seesFileJobs, seesFileMoney } from '@/lib/customer-file/overview'
import { buildRecords } from '@/lib/customer-file/records'
import { mayStartDeal } from '@/lib/customer-file/abilities'
import { mayQuote } from '@/lib/customer-file/quote-href'
import { loadCustomerDocuments } from '@/lib/customer-documents'
import { filesDocHref } from '@/lib/files/files-object'
import { loadOrgProfile } from '@/lib/org-profile'
import { creditLaneWords } from '@/lib/sale-credit-words'
import { fileDb } from '@/lib/customer-file/db'

/** What a closed section shows on its one line (from the file context only: opening is what loads the rest). */
function summaryFor(ctx: FileContext, t: SectionTab): string {
  switch (t) {
    case 'overview':
      return 'Customer details, properties and messages'
    case 'sales':
      return [ctx.proposalCount > 0 ? `${ctx.proposalWord}s ${proposalCountLabel(ctx.proposalCount, ctx.acceptedProposalCount, ctx.signedContract, ctx.declinedProposalCount)}` : `No ${ctx.proposalWord.toLowerCase()}s yet`, agreementState(ctx.stages, { signed: ctx.signedContract, approvedQuoteOnly: ctx.approvedQuoteOnly, proposalWord: ctx.proposalWord })].join(' · ')
    case 'job':
      return ctx.job ? [`Job ${ctx.job.job_number ?? ''}`.trim(), ctx.job.scheduled_date ? `${ctx.installWord ?? 'Install'} ${formatDateShort(ctx.job.scheduled_date)}` : 'Not scheduled'].join(' · ') : ''
    case 'money':
      return ctx.job && ctx.canViewJobBilling && ctx.job.sale_amount != null ? `${formatMoney(ctx.job.sale_amount, { whole: true })} sold` : ''
    case 'files':
      return 'Contracts and documents'
  }
}

/**
 * The whole Customer File as ONE page: Needs doing, then a section per old tab (each reuses that tab's own body,
 * rendered only while open), with the timeline on the side (desktop rail) or as a Notes block (phone). Old tab URLs render this
 * page and scroll to their section.
 */
export default async function FileSinglePage({ customerId, dealId, focus = null, jobTab = null, openParam, tabParam }: { customerId: string; dealId: string; focus?: string | null; jobTab?: string | null; openParam?: string | string[]; /** ?tab= on the job page. */ tabParam?: string | string[] }) {
  if (focus != null && !isFileTab(focus)) notFound()
  const ctx = await loadFile(customerId, dealId)
  if (focus != null && !ctx.tabs.includes(focus as FileTab)) notFound()
  const base = `/c/${customerId}/d/${dealId}`
  const admin = fileDb()
  const orgId = ctx.viewer.orgId
  const records = ctx.records ?? { quotes: [], agreements: [], jobs: [] }
  // A resent quote says its latest send, to people who see quotes (one read, none without a quote that went out).
  const seesQuotes = mayQuote(ctx.tabs, ctx.viewer)
  const sentIds = seesQuotes ? records.quotes.filter((q) => q.sent_at || (q.status && q.status !== 'draft')).map((q) => q.id) : []
  // What the top of the page needs, read together. The rest (people, documents, open sections) streams in below.
  const [{ canSendForm, canEditCustomer }, orgProfile, moneyRead, builder, lastSends, needsDoing] = await Promise.all([
    loadFileAbilities(ctx),
    loadOrgProfile(admin, orgId),
    loadFileMoneyOnce(customerId, dealId),
    loadBuilderState(ctx.viewer, customerId, ctx.category).catch(() => null),
    lastLinkSends(admin, orgId, sentIds),
    NeedsDoingStrip({ ctx }),
  ])
  const { extras, zone, today } = moneyRead
  const contractsInSales = contractsLiveInSales(ctx)
  const manyDeals = ctx.deals.length > 1
  const rows = buildRecords({
    customerId,
    markDeal: manyDeals ? dealId : null,
    ...records,
    invoices: moneyRead.invoices,
    paidJobs: moneyRead.money?.paidJobs,
    today,
    zone,
    lastSends,
    awaiting: saleIsByApproval(orgProfile) ? (q) => quoteWaits(q, ctx.deals.find((d) => d.id === q.opportunity_id)?.status ?? ctx.deal.status) : undefined,
    words: { quote: ctx.proposalWord, job: orgProfile.terms.job },
    see: { quotes: seesQuotes, quoteAmounts: !ctx.viewer.pricingBarred, agreements: ctx.tabs.includes('files'), jobs: seesFileJobs(ctx.viewer), money: seesFileMoney(ctx) },
    agreementHref: (a) => {
      const pdf = filesDocHref(null, a.pdf_url)
      // Not signed yet: opened where it can be resent or voided.
      const to = contractsInSales ? 'sales#contract-section' : 'files#sec-files'
      if (pdf) return { href: pdf, action: 'PDF', newTab: true }
      // This deal's papers are on its job's Files tab; another deal's address opens whatever that file is.
      const onJob = !contractsInSales && inJob && !!ctx.job && (a.opportunity_id ?? dealId) === dealId
      return { href: onJob ? `${base}/job?tab=files` : `/c/${customerId}/d/${a.opportunity_id ?? dealId}?open=${to}`, action: 'Open' }
    },
  })
  const property = !!extras && !builder
  const newDeal = !!extras && mayStartDeal(ctx.viewer, canEditCustomer, ctx.profile.role)
  const headerAdds = extras && (property || newDeal) ? <HeaderAddActions phoneInMore customerId={customerId} customerName={ctx.customer.name} extras={extras} property={property} newDeal={newDeal} propertiesHref={`${base}/overview#properties`} /> : null
  // With a job, its own section holds Money and Files (one of each on the page): the old /money and /files addresses open it there.
  const inJob = ctx.tabs.includes('job')
  const folded = (t: string) => inJob && (t === 'money' || t === 'files')
  const allowed = sectionTabs(ctx.tabs).filter((t) => !folded(t))
  // The part asked for by the address (/money, /files or ?open=money), else the job tab in the path.
  const urlPart = focus ? null : parseOpenParam(openParam)?.find(folded) ?? null
  const jobPart = focus && folded(focus) ? focus : urlPart ?? jobTab
  const target = focus && folded(focus) ? 'job' : focus
  const asked = (v: ReturnType<typeof savedSections>) => v && Array.from(new Set(v.map((t) => (folded(t) ? 'job' : t))))
  const stageSection = currentStageSection(ctx.stages, ctx.landing)
  // Nothing remembered yet: every section starts folded (the list and the next step are already on screen).
  const open = resolveOpen({ allowed, urlOpen: asked(parseOpenParam(openParam)), saved: asked(savedSections(ctx.profile.ui_prefs)), focus: target as FileTab | null })
  const notes = ctx.tabs.includes('notes')
  // The section the address names (its body is there at once).
  const named = target ?? (urlPart ? 'job' : null)
  const urlOpen = asked(parseOpenParam(openParam))
  const surface = surfaceOfSection(stageSection)
  // The job page: a file with a job is its tabbed job, unless the address asks for the sales side or the customer's details.
  // Having a job is not seeing it: without the job tab this is the classic file.
  const asksElsewhere = focus === 'sales' || focus === 'overview' || (!focus && !!urlOpen?.some((t) => t === 'sales' || t === 'overview'))
  const tabbedJob = inJob && !!ctx.job && !asksElsewhere
  const documents = (
    <Suspense fallback={<Skeleton className="h-24 w-full" />}>
      <Documents ctx={ctx} customerId={customerId} known={extras?.access ?? null} allHref={inJob && ctx.job ? `${base}/job?tab=files` : `${base}?open=${Array.from(new Set([...open, 'files'])).join(',')}#sec-files`} />
    </Suspense>
  )
  const people = (
    <Suspense fallback={<Skeleton className="h-24 w-full" />}>
      <People ctx={ctx} companyType={orgProfile.id} closerWord={creditLaneWords(orgProfile.features.canvassing ?? false).closer} />
    </Suspense>
  )
  const records_ = (
    <FileRecords customerId={customerId} billing={moneyRead.billing && seesFileMoney(ctx)} rows={rows} zone={zone} empty="Nothing on file yet.">
      {/* Phone: the newest notes right under the list (the bottom bar's Notes button writes one from anywhere). */}
      {notes && !tabbedJob ? (
        <div className="lg:hidden" data-job-tab="notes">
          <DesktopOnly below>
            <ThreadPanel customerId={customerId} dealId={dealId} variant="latest" pinnedAbove canSeeMoney={ctx.canViewJobBilling} surface={surface} />
          </DesktopOnly>
        </div>
      ) : null}
    </FileRecords>
  )

  if (tabbedJob && ctx.job) {
    const fromQuery = typeof tabParam === 'string' && isJobTab(tabParam) ? tabParam : null
    const part = (jobTab && isJobTab(jobTab) ? jobTab : focus && isJobTab(focus) ? focus : urlPart && isJobTab(urlPart) ? urlPart : fromQuery) as JobTab | null
    const elsewhere = [
      ...(ctx.tabs.includes('sales') ? [{ href: `${base}?open=sales`, label: ctx.tabLabels.sales, detail: summaryFor(ctx, 'sales') }] : []),
      ...(ctx.tabs.includes('overview') ? [{ href: `${base}/overview`, label: 'Customer details', detail: summaryFor(ctx, 'overview') }] : []),
    ]
    return (
      <div id="sec-job" className="mx-auto max-w-5xl">
        <Suspense fallback={<Skeleton className="h-40 w-full" />}>
          <TabBody
            customerId={customerId}
            dealId={dealId}
            tab="job"
            jobTab={part}
            jobView={{
              // Log call, Add note, Remind and Send a form: on the tab the file opens on.
              overviewSlot: (
                <>
                  {needsDoing}
                  <QuickActionBox remindTarget={{ jobId: ctx.job.id, customerId: ctx.customer.id }} canSendForm={canSendForm} canNote={notes} />
                </>
              ),
              overviewEndSlot: (
                <div className="flex flex-col gap-3" data-testid="rest-of-file">
                  <nav aria-label="The rest of this file" className="look-card divide-y divide-surface-line rounded-card border border-surface-line bg-surface shadow-card empty:hidden">
                    {elsewhere.map((l) => (
                      <Link key={l.href} href={l.href} className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-2 text-ink">
                        <span className="min-w-0">
                          <span className="block text-ui-base font-semibold">{l.label}</span>
                          <span className="block break-words text-ui-sm">{l.detail}</span>
                        </span>
                        <span aria-hidden="true">›</span>
                      </Link>
                    ))}
                  </nav>
                  <details className="group" data-testid="all-records">
                    <summary className="look-card flex min-h-[52px] cursor-pointer items-center rounded-card border border-surface-line bg-surface px-4 text-ui-base font-semibold text-ink shadow-card">All records for {ctx.customer.name || 'this customer'}</summary>
                    <div className="mt-3 space-y-3">{records_}</div>
                  </details>
                  <details data-testid="property-people">
                    <summary className="look-card flex min-h-[52px] cursor-pointer items-center rounded-card border border-surface-line bg-surface px-4 text-ui-base font-semibold text-ink shadow-card">Property and people</summary>
                    <div className="mt-3 space-y-3">
                      <PropertyCard properties={extras?.properties ?? []} add={headerAdds} />
                      {people}
                    </div>
                  </details>
                </div>
              ),
              notesSlot: notes ? <ThreadPanel customerId={customerId} dealId={dealId} variant="page" pinnedAbove canSeeMoney={ctx.canViewJobBilling} surface={surface} /> : null,
              // Money for all of this customer's work is its own figure; for one deal the page header already says it.
              money: moneyRead.title === 'Money' ? null : <MoneyCard money={moneyRead.money} failed={moneyRead.failed} title={moneyRead.title} />,
            }}
          />
        </Suspense>
      </div>
    )
  }
  return (
    <FileGrid
      money={<MoneyCard money={moneyRead.money} failed={moneyRead.failed} title={moneyRead.title} />}
      notes={
        // Computer: the notes beside the list, a note away without scrolling.
        notes ? (
          <DesktopOnly>
            <ThreadPanel customerId={customerId} dealId={dealId} variant="inline" pinnedAbove canSeeMoney={ctx.canViewJobBilling} surface={surface} />
          </DesktopOnly>
        ) : null
      }
      more={
        <PhoneFold label="Property, people and files">
          <PropertyCard properties={extras?.properties ?? []} add={headerAdds} />
          {people}
          {documents}
        </PhoneFold>
      }
    >
        <ActiveSectionWatcher />
        {/* A tab or part named in the address is scrolled to; otherwise the page stays at the top (only a #hash moves it). */}
        <ScrollToSection id={focus ? (folded(focus) ? `job-section-${focus}` : `sec-${focus}`) : urlPart ? `job-section-${urlPart}` : undefined} />
        {inJob ? <FoldedHash base={base} /> : null}
        {needsDoing}
        <QuickActionBox remindTarget={ctx.job ? { jobId: ctx.job.id, customerId: ctx.customer.id } : { customerId: ctx.customer.id }} canSendForm={canSendForm} canNote={notes} />
        {records_}
        {allowed.map((t) => {
          // The job is its own tabbed page: here it is one row that opens it.
          if (t === 'job' && ctx.job) {
            return (
              <section key={t} id="sec-job" className="scroll-mt-14">
                <Link href={`${base}/job`} className="look-card flex min-h-[52px] items-center justify-between gap-3 rounded-card border border-surface-line bg-surface px-4 py-2 text-ink shadow-card">
                  <span className="min-w-0">
                    <span className="block text-ui-section font-semibold">{ctx.tabLabels[t]}</span>
                    <span className="block break-words text-ui-sm">{summaryFor(ctx, t)}</span>
                  </span>
                  <span className="shrink-0 text-ui-base font-semibold">Open {JOB_TAB_LABELS.overview.toLowerCase()} ›</span>
                </Link>
              </section>
            )
          }
          const isOpen = open.includes(t)
          return (
            <section key={t} id={`sec-${t}`} className="scroll-mt-14 space-y-3">
              <SectionToggle base={base} tab={t} title={ctx.tabLabels[t]} summary={summaryFor(ctx, t)} open={isOpen} openSet={open} />
              {isOpen && (
                <div id={`sec-body-${t}`}>
                  <Suspense fallback={<Skeleton className="h-40 w-full" />}>
                    <WhenSeen eager={t === named || !!urlOpen?.includes(t)}>
                      <TabBody customerId={customerId} dealId={dealId} tab={t} />
                    </WhenSeen>
                  </Suspense>
                </div>
              )}
            </section>
          )
        })}
    </FileGrid>
  )
}

async function People({ ctx, companyType, closerWord }: { ctx: FileContext; companyType: string; closerWord: string }) {
  const people = await loadDealPeople(fileDb(), ctx.viewer, companyType, ctx.deal).catch(() => ({ closer: null, setter: null }))
  return <PeopleCard closerWord={closerWord} closer={people.closer} setter={people.setter} />
}

/** Documents: the same access answer as the Files section (never for pricing-barred roles). */
async function Documents({ ctx, customerId, known, allHref }: { ctx: FileContext; customerId: string; known: CustomerAccess | null; allHref: string }) {
  const admin = fileDb()
  const access = ctx.tabs.includes('files') ? known ?? (await resolveCustomerAccess(admin, ctx.viewer, customerId).catch(() => null)) : null
  const docs = access?.documents ? await loadCustomerDocuments(admin, ctx.viewer.orgId, customerId, access.own).catch(() => []) : []
  return <FilesCard customerId={customerId} docs={docs} allHref={allHref} />
}
