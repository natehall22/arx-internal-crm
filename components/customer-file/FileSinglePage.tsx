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
import { currentStageSection, parseOpenParam, resolveOpen, savedSections, sectionTabs, type SectionTab } from '@/lib/customer-file/sections'
import { agreementState, proposalCountLabel } from '@/lib/customer-file/stage'
import { formatDateShort, formatMoney, formatPhone } from '@/lib/format'

/** What a closed section shows on its one line (from the file context only: opening is what loads the rest). */
function summaryFor(ctx: FileContext, t: SectionTab): string {
  switch (t) {
    case 'overview':
      return [ctx.customer.phone ? formatPhone(ctx.customer.phone) : null, ctx.deal.address_text || ctx.customer.address_text].filter(Boolean).join(' · ')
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
  const { canSendForm } = await loadFileAbilities(ctx)
  const builder = await loadBuilderState(ctx.viewer, customerId, ctx.category).catch(() => null)
  // A builder's deal with no pipeline yet: its quote is a one-off job and lives under the header's More, not in the quick actions.
  const leads = builderLeads(ctx, builder)
  const quoteHref = leads ? null : quoteHrefFor(ctx)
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
    <>
      <FileTabs base={base} tabs={ctx.tabs} open={open} labels={ctx.tabLabels} canBill={ctx.canViewJobBilling} />
      <div className="file-quiet space-y-4 py-4">
        <ActiveSectionWatcher />
        {/* A tab or part named in the address is scrolled to; otherwise the page stays at the top (only a #hash moves it). */}
        <ScrollToSection id={focus ? (folded(focus) ? `job-section-${focus}` : `sec-${focus}`) : urlPart ? `job-section-${urlPart}` : undefined} />
        {inJob ? <FoldedHash base={base} /> : null}
        <NeedsDoingStrip ctx={ctx} />
        <QuickActionBox remindTarget={ctx.job ? { jobId: ctx.job.id, customerId: ctx.customer.id } : { customerId: ctx.customer.id }} quoteHref={quoteHref} quoteLabel={`Create ${ctx.proposalWord.toLowerCase()}`} canSendForm={canSendForm} canNote={ctx.tabs.includes('notes')} />
        {allowed.map((t) => {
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
            <ThreadPanel customerId={customerId} dealId={dealId} variant="page" surface="job" />
          </div>
        ) : null}
      </div>
    </>
  )
}
