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
import { builderLeads } from '@/lib/customer-file/bar'
import { loadBuilderState } from '@/lib/customer-file/builder-state'
import { quoteHrefFor } from '@/lib/customer-file/quote-href'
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
export default async function FileSinglePage({ customerId, dealId, focus = null, jobTab = null, openParam }: { customerId: string; dealId: string; focus?: string | null; jobTab?: string | null; openParam?: string | string[] }) {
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
  // A builder's deal with no pipeline yet: its quote is a one-off job and lives under the header's More, not in the quick actions.
  const leads = builderLeads(ctx, builder)
  // A quote is offered once: as the header's next step when it is that, else on the list.
  const nextKey = ctx.stages.find((s) => s.state === 'current')?.key
  const quoteHref = leads || ((ctx.next || ctx.nextLater) && (nextKey === 'proposal' || ctx.stages.some((s) => s.declined))) ? null : quoteHrefFor(ctx)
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
      return pdf ? { href: pdf, action: 'PDF', newTab: true } : { href: `/c/${customerId}/d/${a.opportunity_id ?? dealId}?open=${to}`, action: 'Open' }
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
          <Suspense fallback={<Skeleton className="h-24 w-full" />}>
            <People ctx={ctx} companyType={orgProfile.id} closerWord={creditLaneWords(orgProfile.features.canvassing ?? false).closer} />
          </Suspense>
          <Suspense fallback={<Skeleton className="h-24 w-full" />}>
            <Documents ctx={ctx} customerId={customerId} known={extras?.access ?? null} allHref={`${base}?open=${Array.from(new Set([...open, inJob ? 'job' : 'files'])).join(',')}#sec-${inJob ? 'job' : 'files'}`} />
          </Suspense>
        </PhoneFold>
      }
    >
        <ActiveSectionWatcher />
        {/* A tab or part named in the address is scrolled to; otherwise the page stays at the top (only a #hash moves it). */}
        <ScrollToSection id={focus ? (folded(focus) ? `job-section-${focus}` : `sec-${focus}`) : urlPart ? `job-section-${urlPart}` : undefined} />
        {inJob ? <FoldedHash base={base} /> : null}
        {needsDoing}
        <QuickActionBox remindTarget={ctx.job ? { jobId: ctx.job.id, customerId: ctx.customer.id } : { customerId: ctx.customer.id }} canSendForm={canSendForm} canNote={notes} />
        <FileRecords customerId={customerId} billing={moneyRead.billing && seesFileMoney(ctx)} rows={rows} zone={zone} add={quoteHref ? { href: quoteHref, label: `New ${ctx.proposalWord.toLowerCase()}` } : null} empty="Nothing on file yet.">
          {/* Phone: the newest notes right under the list (the bottom bar's Notes button writes one from anywhere). */}
          {notes ? (
            <div className="lg:hidden" data-job-tab="notes">
              <DesktopOnly below>
                <ThreadPanel customerId={customerId} dealId={dealId} variant="latest" pinnedAbove canSeeMoney={ctx.canViewJobBilling} surface={surface} />
              </DesktopOnly>
            </div>
          ) : null}
        </FileRecords>
        {allowed.map((t) => {
          const isOpen = open.includes(t)
          return (
            <section key={t} id={`sec-${t}`} className="scroll-mt-14 space-y-3">
              <SectionToggle base={base} tab={t} title={ctx.tabLabels[t]} summary={summaryFor(ctx, t)} open={isOpen} openSet={open} />
              {isOpen && (
                <div id={`sec-body-${t}`}>
                  <Suspense fallback={<Skeleton className="h-40 w-full" />}>
                    <WhenSeen eager={t === named || !!urlOpen?.includes(t)}>
                      <TabBody customerId={customerId} dealId={dealId} tab={t} jobTab={t === named ? jobPart : null} />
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
