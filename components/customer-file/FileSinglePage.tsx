import { notFound } from 'next/navigation'

import { FoldedHash } from '@/components/customer-file/JobPartLinks'
import FileTabs from '@/components/customer-file/FileTabs'
import NeedsDoingStrip from '@/components/customer-file/NeedsDoingStrip'
import ActiveSectionWatcher from '@/components/customer-file/ActiveSectionWatcher'
import ScrollToSection from '@/components/customer-file/ScrollToSection'
import SectionToggle from '@/components/customer-file/SectionToggle'
import TabBody from '@/components/customer-file/TabBody'
import ThreadPanel from '@/components/customer-file/ThreadPanel'
import QuickActionBox from '@/components/customer-file/QuickActionBox'
import { builderLeads } from '@/lib/customer-file/bar'
import { loadBuilderState } from '@/lib/customer-file/builder-state'
import { quoteHrefFor } from '@/lib/customer-file/quote-href'
import { loadFileAbilities } from '@/lib/customer-file/abilities'
import { isFileTab, type FileTab } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'
import { loadFile } from '@/lib/customer-file/load'
import { currentStageSection, parseOpenParam, resolveOpen, savedSections, sectionTabs, surfaceOfSection, type SectionTab } from '@/lib/customer-file/sections'
import { agreementState, proposalCountLabel } from '@/lib/customer-file/stage'
import { formatDateShort, formatMoney } from '@/lib/format'
import { HeaderAddActions } from '@/components/customer-file/CustomerRecords'
import DesktopOnly from '@/components/customer-file/DesktopOnly'
import FileGrid from '@/components/customer-file/FileGrid'
import RecordsCard from '@/components/customer-file/RecordsCard'
import { ContactCard, FilesCard, MoneyCard, PeopleCard, PropertyCard } from '@/components/customer-file/SideCards'
import { requireAuth } from '@/lib/auth'
import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { loadHeaderExtrasOnce } from '@/lib/customer-file/customer-extras'
import { loadDealPeople, loadFileMoney, seesFileJobs, seesFileMoney } from '@/lib/customer-file/overview'
import { buildRecords } from '@/lib/customer-file/records'
import { mayStartDeal } from '@/lib/customer-file/abilities'
import { mayQuote } from '@/lib/customer-file/quote-href'
import { loadCustomerDocuments } from '@/lib/customer-documents'
import { loadLastContacts } from '@/lib/customer-last-contact'
import { filesDocHref } from '@/lib/files/files-object'
import { loadOrgProfile } from '@/lib/org-profile'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { creditLaneWords } from '@/lib/sale-credit-words'
import { createServiceClient } from '@/lib/supabase/service'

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
  const { canSendForm, canEditCustomer } = await loadFileAbilities(ctx)
  const admin = createServiceClient()
  const orgId = ctx.viewer.orgId
  const { authUser } = await requireAuth()
  const orgProfile = await loadOrgProfile(admin, orgId)
  // Service and builder companies show "Last contact" (roofing shows nothing new).
  const lastContact = orgProfile.features.servicePlans || orgProfile.features.projectTools ? ((await loadLastContacts(admin, orgId, authUser.id, [customerId])).get(customerId) ?? null) : undefined
  const [extras, moneyRead, people, zone] = await Promise.all([
    loadHeaderExtrasOnce(admin, ctx.viewer, customerId).catch(() => null),
    loadFileMoney(admin, ctx),
    loadDealPeople(admin, orgId, ctx.deal).catch(() => ({ closer: null, setter: null })),
    loadOrgTimeZone(admin, orgId),
  ])
  // Documents: the same access answer as the Files section (never for pricing-barred roles).
  const access = ctx.tabs.includes('files') ? extras?.access ?? (await resolveCustomerAccess(admin, ctx.viewer, customerId).catch(() => null)) : null
  const docs = access?.documents ? await loadCustomerDocuments(admin, orgId, customerId, access.own).catch(() => []) : []
  const builder = await loadBuilderState(ctx.viewer, customerId, ctx.category).catch(() => null)
  // A builder's deal with no pipeline yet: its quote is a one-off job and lives under the header's More, not in the quick actions.
  const leads = builderLeads(ctx, builder)
  // A quote is offered once: as the header's next step when it is that, else on the list.
  const nextKey = ctx.stages.find((s) => s.state === 'current')?.key
  const quoteHref = leads || (ctx.next && (nextKey === 'proposal' || ctx.stages.some((s) => s.declined))) ? null : quoteHrefFor(ctx)
  const records = ctx.records ?? { quotes: [], agreements: [], jobs: [] }
  const rows = buildRecords({
    customerId,
    ...records,
    invoices: moneyRead.invoices,
    paidJobs: moneyRead.money?.paidJobs,
    words: { quote: ctx.proposalWord, job: orgProfile.terms.job },
    see: { quotes: mayQuote(ctx.tabs, ctx.viewer), quoteAmounts: !ctx.viewer.pricingBarred, agreements: ctx.tabs.includes('files'), jobs: seesFileJobs(ctx.viewer), money: seesFileMoney(ctx) },
    agreementHref: (a) => {
      const pdf = filesDocHref(null, a.pdf_url)
      return pdf ? { href: pdf, action: 'PDF', newTab: true } : { href: `/c/${customerId}/d/${a.opportunity_id ?? dealId}?open=files#sec-files`, action: 'Open' }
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
  const open = resolveOpen({ allowed, urlOpen: asked(parseOpenParam(openParam)), saved: asked(savedSections(ctx.profile.ui_prefs)), focus: target as FileTab | null, current: folded(stageSection) ? 'job' : stageSection })
  return (
    <FileGrid
      contact={<ContactCard customer={ctx.customer} dealId={dealId} surface={ctx.job ? 'job' : 'overview'} mapsAddress={ctx.deal.address_text || ctx.customer.address_text} lastContact={lastContact} />}
      money={<MoneyCard money={moneyRead.money} failed={moneyRead.failed} />}
      side={
        <>
          <PropertyCard properties={extras?.properties ?? []} add={headerAdds} />
          <PeopleCard closerWord={creditLaneWords(orgProfile.features.canvassing ?? false).closer} closer={people.closer} setter={people.setter} />
          <FilesCard customerId={customerId} docs={docs} allHref={`${base}?open=${Array.from(new Set([...open, inJob ? 'job' : 'files'])).join(',')}#sec-${inJob ? 'job' : 'files'}`} />
        </>
      }
    >
        <ActiveSectionWatcher />
        {/* A tab or part named in the address is scrolled to; otherwise the page stays at the top (only a #hash moves it). */}
        <ScrollToSection id={focus ? (folded(focus) ? `job-section-${focus}` : `sec-${focus}`) : urlPart ? `job-section-${urlPart}` : undefined} />
        {inJob ? <FoldedHash base={base} /> : null}
        <NeedsDoingStrip ctx={ctx} />
        <RecordsCard rows={rows} zone={zone} add={quoteHref ? { href: quoteHref, label: `New ${ctx.proposalWord.toLowerCase()}` } : null} empty="Nothing on file yet." />
        <QuickActionBox remindTarget={ctx.job ? { jobId: ctx.job.id, customerId: ctx.customer.id } : { customerId: ctx.customer.id }} canSendForm={canSendForm} canNote={ctx.tabs.includes('notes')} />
        {/* Computer: activity and notes under the list. Phone: the bottom bar's Notes button. */}
        {ctx.tabs.includes('notes') ? (
          <div className="hidden lg:block">
            <DesktopOnly>
              <ThreadPanel customerId={customerId} dealId={dealId} variant="inline" pinnedAbove canSeeMoney={ctx.canViewJobBilling} surface={surfaceOfSection(stageSection)} />
            </DesktopOnly>
          </div>
        ) : null}
        <FileTabs base={base} tabs={ctx.tabs} open={open} labels={ctx.tabLabels} canBill={ctx.canViewJobBilling} />        {allowed.map((t) => {
          const isOpen = open.includes(t)
          return (
            <section key={t} id={`sec-${t}`} className="scroll-mt-14 space-y-3">
              <SectionToggle base={base} tab={t} title={ctx.tabLabels[t]} summary={summaryFor(ctx, t)} open={isOpen} openSet={open} />
              {isOpen && (
                <div id={`sec-body-${t}`}>
                  <TabBody customerId={customerId} dealId={dealId} tab={t} jobTab={t === (target ?? (urlPart ? 'job' : null)) ? jobPart : null} />
                </div>
              )}
            </section>
          )
        })}
        {/* Phone: the job's notes sit after everything else (the bottom bar's Notes button opens them as a sheet from anywhere). */}
        {inJob && ctx.tabs.includes('notes') && open.includes('job') ? (
          <div className="lg:hidden" data-job-tab="notes">
            <ThreadPanel customerId={customerId} dealId={dealId} variant="page" pinnedAbove surface="job" />
          </div>
        ) : null}
    </FileGrid>
  )
}
