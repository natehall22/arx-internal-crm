import { notFound } from 'next/navigation'

import ContactLine from '@/components/customer-file/ContactLine'
import FileTabs from '@/components/customer-file/FileTabs'
import NeedsDoingStrip from '@/components/customer-file/NeedsDoingStrip'
import ActiveSectionWatcher from '@/components/customer-file/ActiveSectionWatcher'
import FixTargetArrival from '@/components/FixTargetArrival'
import ScrollToSection from '@/components/customer-file/ScrollToSection'
import SectionToggle from '@/components/customer-file/SectionToggle'
import TabBody from '@/components/customer-file/TabBody'
import QuickActionBox from '@/components/customer-file/QuickActionBox'
import { builderLeads } from '@/lib/customer-file/bar'
import { loadBuilderState } from '@/lib/customer-file/builder-state'
import { quoteHrefFor } from '@/lib/customer-file/quote-href'
import { loadFileAbilities } from '@/lib/customer-file/abilities'
import { isFileTab, type FileTab } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'
import { loadFile } from '@/lib/customer-file/load'
import { currentStageSection, parseOpenParam, resolveOpen, savedSections, sectionTabs, type SectionTab } from '@/lib/customer-file/sections'
import { proposalCountLabel } from '@/lib/customer-file/stage'
import { jobTabForTarget, type FixTarget } from '@/lib/fix-target'
import { formatDateShort, formatMoney } from '@/lib/format'

/** One line of where the deal stands, built from data. Money words only for people who see money. */
export function snapshotLine(ctx: FileContext): string {
  const cur = ctx.stages.find((s) => s.state === 'current')
  const parts: string[] = []
  if (cur) parts.push(`Now: ${cur.label}`)
  else if (ctx.job?.status === 'cancelled') parts.push('Cancelled')
  else parts.push('All steps done')
  if (ctx.proposalCount > 0) parts.push(`${ctx.proposalWord}s ${proposalCountLabel(ctx.proposalCount, ctx.acceptedProposalCount, ctx.signedContract, ctx.declinedProposalCount)}`)
  if (ctx.job?.scheduled_date) parts.push(`Install ${formatDateShort(ctx.job.scheduled_date)}`)
  if (ctx.canViewJobBilling && ctx.job?.sale_amount != null) parts.push(`${formatMoney(ctx.job.sale_amount, { whole: true })} sold`)
  return parts.join(' · ')
}

/** What a closed section shows on its one line (from the file context only: opening is what loads the rest). */
function summaryFor(ctx: FileContext, t: SectionTab): string {
  switch (t) {
    case 'overview':
      return [ctx.customer.phone, ctx.deal.address_text || ctx.customer.address_text].filter(Boolean).join(' · ')
    case 'sales':
      return [ctx.proposalCount > 0 ? `${ctx.proposalWord}s ${proposalCountLabel(ctx.proposalCount, ctx.acceptedProposalCount, ctx.signedContract, ctx.declinedProposalCount)}` : `No ${ctx.proposalWord.toLowerCase()}s yet`, ctx.signedContract ? 'Signed' : 'Not signed'].join(' · ')
    case 'job':
      return ctx.job ? [`Job ${ctx.job.job_number ?? ''}`.trim(), ctx.job.scheduled_date ? `Install ${formatDateShort(ctx.job.scheduled_date)}` : 'Not scheduled'].join(' · ') : ''
    case 'money':
      return ctx.job && ctx.canViewJobBilling && ctx.job.sale_amount != null ? `${formatMoney(ctx.job.sale_amount, { whole: true })} sold` : ''
    case 'files':
      return 'Contracts and documents'
  }
}

/**
 * The whole Customer File as ONE page: snapshot line, Needs doing, then a section per old tab (each reuses that tab's own body,
 * rendered only while open), with the timeline on the side (desktop rail) or as a Notes block (phone). Old tab URLs render this
 * page and scroll to their section.
 */
export default async function FileSinglePage({ customerId, dealId, focus = null, jobTab = null, openParam, target = null }: { customerId: string; dealId: string; focus?: string | null; jobTab?: string | null; openParam?: string | string[]; /** A fix link's block inside the focused section (lib/fix-target.ts). */ target?: FixTarget | null }) {
  if (focus != null && !isFileTab(focus)) notFound()
  const ctx = await loadFile(customerId, dealId)
  if (focus != null && !ctx.tabs.includes(focus as FileTab)) notFound()
  const base = `/c/${customerId}/d/${dealId}`
  const { canSendForm, canEditCustomer } = await loadFileAbilities(ctx)
  const builder = await loadBuilderState(ctx.viewer, customerId, ctx.category).catch(() => null)
  // A builder's deal with no pipeline yet: its quote is a one-off job and lives under the header's More, not in the quick actions.
  const leads = builderLeads(ctx, builder)
  const quoteHref = leads ? null : quoteHrefFor(ctx)
  const allowed = sectionTabs(ctx.tabs)
  const open = resolveOpen({ allowed, urlOpen: parseOpenParam(openParam), saved: savedSections(ctx.profile.ui_prefs), focus: focus as FileTab | null, current: currentStageSection(ctx.stages, ctx.landing) })
  return (
    <>
      <FileTabs base={base} tabs={ctx.tabs} open={open} labels={ctx.tabLabels} />
      <div className="space-y-4 py-4">
        <ActiveSectionWatcher />
        {/* A fix link scrolls to its own block (and rings it); everything else scrolls to the section. */}
        {focus && !target ? <ScrollToSection id={`sec-${focus}`} /> : null}
        {focus && target ? <FixTargetArrival target={target} fallbackId={`sec-${focus}`} /> : null}
        {/* A builder's progress line is in the header; "Now: Lead" is the homeowner path (a builder's deal with its own pipeline keeps it). */}
        {leads ? null : <p data-testid="snapshot-line" className="text-ui-base font-semibold text-ink">{snapshotLine(ctx)}</p>}
        <ContactLine customerId={ctx.customer.id} phone={ctx.customer.phone} email={ctx.customer.email} canEdit={canEditCustomer} />
        <NeedsDoingStrip ctx={ctx} />
        <QuickActionBox remindTarget={ctx.job ? { jobId: ctx.job.id, customerId: ctx.customer.id } : { customerId: ctx.customer.id }} quoteHref={quoteHref} quoteLabel={`Send ${ctx.proposalWord.toLowerCase()}`} canSendForm={canSendForm} canNote={ctx.tabs.includes('notes')} />
        {allowed.map((t) => {
          const isOpen = open.includes(t)
          return (
            <section key={t} id={`sec-${t}`} className="scroll-mt-14 space-y-3">
              <SectionToggle base={base} tab={t} title={ctx.tabLabels[t]} summary={summaryFor(ctx, t)} open={isOpen} openSet={open} />
              {isOpen && (
                <div id={`sec-body-${t}`}>
                  <TabBody customerId={customerId} dealId={dealId} tab={t} jobTab={t === focus ? jobTab ?? (t === 'job' ? jobTabForTarget(target) : null) : null} />
                </div>
              )}
            </section>
          )
        })}
      </div>
    </>
  )
}
