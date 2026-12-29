import Link from 'next/link'
import { Suspense } from 'react'
import { ChevronRight, ExternalLink, MapPin, TriangleAlert, Plus } from 'lucide-react'

import { TradeChip as TradeDotChip } from '@/components/ui/trade-chip'
import FileActions, { FileContactButtons } from '@/components/customer-file/FileActions'
import ContactLine from '@/components/customer-file/ContactLine'
import LogCallButton from '@/components/customer-file/LogCallButton'
import OwedButton from '@/components/customer-file/OwedButton'
import OtherWorkList from '@/components/customer-file/OtherWorkList'
import { StatusPill } from '@/components/ui'
import RecordHeader from '@/components/record/RecordHeader'
import Stepper from '@/components/customer-file/Stepper'
import JobActionLink from '@/components/customer-file/JobActionLink'
import UnpinButton from '@/components/customer-file/UnpinButton'
import BuilderActions from '@/components/customer-file/BuilderActions'
import CreateAddOnOpportunityButton from '@/components/customers/CreateAddOnOpportunityButton'
import { categoryLabel } from '@/lib/categories'
import type { BuilderState } from '@/lib/builder-customer'
import { quoteHrefFor } from '@/lib/customer-file/quote-href'
import NotesSheetButton from '@/components/customer-file/NotesSheetButton'
import { BottomBar, ON_TAB_BAR } from '@/components/ui/bottom-bar'
import { Button } from '@/components/ui/button'
import { tabsFor } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'
import { currentStageSection, surfaceOfSection } from '@/lib/customer-file/sections'
import { describeLastContact, type LastContact } from '@/lib/customer-last-contact'
import { fileJobHref, type HeaderMoney } from '@/lib/customer-file/records'
import { MoreMenu } from '@/components/ui/more-menu'
import { statusMeta } from '@/lib/status'
import { builderBarOpts, builderLeads, fileBar } from '@/lib/customer-file/bar'

/** Identity card: who, where, which deal, where it stands, the one next step, pinned alerts. Contact, money and the records are on the page below. */
export default function FileHeader({ ctx, moreLinks = [], deleteDeal = false, phoneAdds = [], canSendForSignature = false, canEditCustomer = false, builder = null, money = null, lastContact }: { ctx: FileContext; /** More-menu links (the lead behind this deal). */ moreLinks?: Array<{ key: string; label: string; href: string }>; /** Delete deal in More (canDeleteDeal). */ deleteDeal?: boolean; /** The add buttons on the Property card are hidden on a phone and listed in More instead. */ phoneAdds?: Array<'add-property' | 'new-deal'>; canSendForSignature?: boolean; canEditCustomer?: boolean; /** A builder customer (lib/customer-file/builder-state.ts): lots first. Null = the homeowner header, unchanged. */ builder?: BuilderState | null; /** What is owed (null = not for this viewer). */ money?: HeaderMoney | null; /** Undefined = not shown for this company. */ lastContact?: LastContact | null }) {
  const { customer, deal, deals, job, stages, pinned } = ctx
  const bar = fileBar(ctx, builderBarOpts(ctx, builder))
  // The same people the notes route offers pinning to.
  const canPin = ctx.viewer.ownerLike || ctx.viewer.jobEdit || ctx.viewer.managerLike
  // A builder's deal with no pipeline of its own: the lots path replaces the homeowner stepper and next step (its quote is a one-off, under More). A deal that has its own pipeline keeps all of it.
  const leads = builderLeads(ctx, builder)
  const quoteHref = quoteHrefFor(ctx)
  // A quote is offered once: as the next step when it is that, else as the header's "New quote".
  const quoteIsNext = !!(ctx.next || ctx.nextLater) && (stages.find((s) => s.state === 'current')?.key === 'proposal' || stages.some((s) => s.declined))
  const base = `/c/${customer.id}/d/${deal.id}`
  const maps = deal.address_text || customer.address_text
  // A button per deal reads by its job; past three they fold into one picker.
  // Production is never named to someone without the Job section (field roles): their buttons keep the address.
  const seesJobs = tabsFor(ctx.viewer, { hasJob: true }).includes('job')
  // Newest first, so the last one set is the newest; this deal's is the job the badge above names.
  const jobOf = new Map(((seesJobs && ctx.records?.jobs) || []).slice().reverse().flatMap((j) => (j.opportunity_id ? [[j.opportunity_id, j] as const] : [])))
  const dealName = (d: FileContext['deals'][number]) => {
    const j = seesJobs && d.id === deal.id && job ? job : jobOf.get(d.id)
    return j?.job_number ? `Job ${j.job_number} · ${statusMeta('job', j.status).label}` : `${(d.address_text || 'Deal').slice(0, 28)} · ${new Date(d.created_at).getFullYear()}`
  }
  const dealHref = (id: string) => `/c/${customer.id}/d/${id}`
  const dealLink = (d: FileContext['deals'][number]) => (
    <Link key={d.id} href={dealHref(d.id)} aria-current={d.id === deal.id ? 'page' : undefined} className={`inline-flex min-h-tap shrink-0 items-center rounded-ui border px-3 text-ui-sm ${d.id === deal.id ? 'border-accent bg-accent-soft font-semibold text-ink' : 'border-surface-line text-ink'}`}>
      {dealName(d)}
    </Link>
  )
  // Owed with no unpaid invoice: this deal's Money section when the viewer has one and the job that owes is this deal's, else
  // that job (for someone who is shown jobs), else no link.
  const owing = ctx.records?.jobs.find((j) => j.id === money?.owingJobId)
  const owedHref = ctx.tabs.includes('money') && (!owing || owing.opportunity_id === deal.id) ? `${base}/money` : owing && seesJobs ? fileJobHref(customer.id, owing) : null
  const dealAddressDiffers = !!deal.address_text && !!customer.address_text && squash(deal.address_text) !== squash(customer.address_text)
  return (
    <RecordHeader
      back={{ href: '/customers', label: 'Customers' }}
      name={customer.name || 'Customer'}
      dataFix={deal.lead_id ? `lead:${deal.lead_id}` : undefined}
      badges={
        <>
          {job ? (
            // One piece, so the number stays beside the status when a phone's top line wraps; on the narrowest it goes under it, clear of More.
            <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 whitespace-nowrap">
              <StatusPill domain="job" value={job.status} />
              <span className="text-ui-sm font-semibold tabular-nums text-ink">Job {job.job_number}</span>
            </span>
          ) : deal.status ? (
            <StatusPill domain="opportunity" value={deal.status} />
          ) : null}
          {builder ? <TradeDotChip kind="category" slug={ctx.category} list={ctx.categories} data-testid="category-chip">{categoryLabel(ctx.category, ctx.categories)}</TradeDotChip> : null}
          {/* The job page's own chips (paid, method, trade): lib/customer-file/job-header.ts. */}
          {job ? <span className="contents" data-file-slot="chips" /> : null}
        </>
      }
      // One row: where (opens the map), then on a computer the number and email themselves (a phone has the buttons below).
      meta={
        <>
          {maps ? (
            <a href={`https://maps.google.com/?q=${encodeURIComponent(maps)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-tap items-center gap-1.5 break-words text-ui-base text-ink underline underline-offset-2">
              <span className="min-w-0 break-words">{maps}</span>
              <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            </a>
          ) : null}
          <div className="hidden lg:block"><ContactLine customerId={customer.id} phone={customer.phone} email={customer.email} canEdit={canEditCustomer} /></div>
          {dealAddressDiffers ? <p className="text-ui-sm text-ink">Customer address: {customer.address_text}</p> : null}
          {/* Reach them: Call (a phone shows the number), Text, Email, Directions, and when anyone last did. */}
          <div className="flex flex-wrap items-center gap-2 [&>div:first-child]:contents" data-testid="contact-actions">
            <FileContactButtons customer={customer} dealId={deal.id} surface={job ? 'job' : 'overview'} />
            {maps ? (
              <Button asChild variant="secondary" size="sm" className="min-w-tap">
                <a href={`https://maps.google.com/?q=${encodeURIComponent(maps)}`} target="_blank" rel="noopener noreferrer" aria-label="Directions"><MapPin aria-hidden="true" className="h-4 w-4 sm:mr-1" strokeWidth={1.75} /><span className="sr-only sm:not-sr-only">Directions</span></a>
              </Button>
            ) : null}
            {/* Log call, Add note, + Task from the job's Overview, on a computer. */}
            {job ? <span className="contents" data-file-slot="quick" /> : null}
          </div>
          {/* The sales action, apart from the ways to reach them; the one gold button stays the next step. */}
          {quoteHref && !leads && !quoteIsNext && (!ctx.newWork || ctx.newWork.mayStart) ? (
            <div className="flex" data-testid="sales-action">
              {ctx.newWork ? (
                <CreateAddOnOpportunityButton customerId={customer.id} customerName={customer.name} inline quoteLabel={`New ${ctx.proposalWord.toLowerCase()} for more work`} />
              ) : (
                <Button asChild variant="secondary" className="border-2 border-ink text-base font-semibold"><Link href={quoteHref}><Plus aria-hidden="true" className="mr-1 h-4 w-4" strokeWidth={2} />New {ctx.proposalWord.toLowerCase()}</Link></Button>
              )}
            </div>
          ) : null}
          {lastContact !== undefined ? <p className="text-ui-sm font-semibold text-ink">Last contact: {describeLastContact(lastContact)}</p> : null}
          {deals.length > 1 && (
            <nav aria-label="Deals" className="flex max-w-full flex-wrap gap-2">
              {deals.length > 3 ? (
                <>
                  {deals.filter((d) => d.id === deal.id).map(dealLink)}
                  <MoreMenu label={`${deals.length} deals`} items={deals.map((d) => ({ key: d.id, label: dealName(d), href: dealHref(d.id) }))} />
                </>
              ) : deals.map(dealLink)}
            </nav>
          )}
        </>
      }
      smallActions
      actions={
        <FileActions
          customer={customer}
          deal={{ id: deal.id, address_text: deal.address_text, lead_id: deal.lead_id }}
          canEditCustomer={canEditCustomer}
          canSendForm={canSendForSignature}
          extraItems={[...(quoteHref && leads ? [{ key: 'start-quote', label: `Start ${ctx.proposalWord.toLowerCase()}`, href: quoteHref }] : []), ...moreLinks]}
          phoneAdds={phoneAdds}
          deleteDeal={deleteDeal}
        />
      }
    >
      <OtherWorkList lines={ctx.otherWork} />

      {/* Where it stands, then the ONE next step. Phone: the bottom bar holds Notes (full-height sheet) and the next step; from
          lg up Notes is the side rail and the next step sits beside the steps. */}
      <div className="flex flex-col gap-3 border-t border-surface-line pt-3 lg:flex-row lg:flex-wrap lg:items-center lg:justify-end">
        <div className="min-w-0 lg:flex-1 lg:basis-[39rem]">
          {builder && leads ? <p className="text-ui-sm font-semibold text-ink" data-testid="builder-progress">{builder.progressLine}</p> : <Stepper ctx={ctx} base={base} />}
        </div>
        {/* One group from lg, so what is owed and the next step never split onto two lines. */}
        <div className="contents lg:flex lg:shrink-0 lg:items-center lg:gap-3">
          {money ? <OwedButton money={money} href={owedHref} /> : null}
          {/* The job's other buttons, plain, beside the one gold next step. */}
          {job ? <div className="contents" data-file-slot="actions" /> : null}
          {bar.show && (
            <BottomBar nav inlineAt="lg" className={`${ON_TAB_BAR} shrink-0 max-lg:z-[35] lg:pt-0 ${bar.next || (ctx.nextLater && !leads) || builder?.lots ? '' : 'lg:hidden'}`}>
              {bar.notes && <NotesSheetButton customerId={customer.id} dealId={deal.id} canSeeMoney={ctx.canViewJobBilling} surface={surfaceOfSection(currentStageSection(stages, ctx.landing))} />}
              {ctx.nextLater && !leads ? (
                // Still being worked out (materials, trades or payments): the rest of the header does not wait for it.
                <Suspense fallback={<span aria-hidden="true" className="min-h-tap flex-1 lg:w-40 lg:flex-none" />}>
                  <LaterStep later={ctx.nextLater} tabs={ctx.tabs} base={base} hasJobSection={seesJobs && !!job} jobId={job?.id} logCall={!builder?.lots && bar.notes} />
                </Suspense>
              ) : (
                <NextStep next={bar.next} base={base} hasJobSection={seesJobs && !!job} jobId={job?.id} logCall={!builder?.lots && bar.notes} />
              )}
              {builder?.lots ? (
                // Beside the deal's own next step it is the second button (secondary). Sending an agreement is per development, on each row of the Developments card.
                <BuilderActions customerId={builder.customerId} lots={builder.lots} secondary={!!bar.next || (!!ctx.nextLater && !leads)} />
              ) : null}
            </BottomBar>
          )}
        </div>
      </div>

      {/* The rest of the job's header: money strip, lot steps, cancelled. */}
      {job ? <div className="flex flex-col gap-3 empty:hidden" data-file-slot="job" /> : null}

      {pinned.length > 0 && (
        <ul aria-label="Pinned alerts" className="space-y-2">
          {pinned.slice(0, 3).map((p) => (
            <li key={p.id} className="flex items-start gap-2 rounded-box border border-amber-500 bg-amber-50 px-3 py-2 text-ui-base font-semibold text-ink">
              <TriangleAlert aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-amber-700" strokeWidth={2} />
              <span className="min-w-0 break-words">{p.body}</span>
              {canPin ? <UnpinButton messageId={p.id} /> : null}
            </li>
          ))}
        </ul>
      )}
    </RecordHeader>
  )
}

/** The header's one next step; with none, Log call takes its place. */
function NextStep({ next, base, hasJobSection, jobId, logCall }: { next: FileContext['next']; base: string; /** The job's tabbed page holds this file's job, money and files. */ hasJobSection: boolean; jobId?: string; logCall: boolean }) {
  if (!next) return logCall ? <LogCallButton /> : null
  if (next.waiting) return <p className="flex min-h-tap flex-1 items-center justify-center text-ui-base font-semibold text-ink lg:flex-none">{next.label}</p>
  const arrow = <ChevronRight aria-hidden="true" className="ml-1 h-4 w-4" strokeWidth={2} />
  // Always names the job tab: the same page already showing another tab follows the address (components/job/JobTabs.tsx).
  const to = next.tab === 'job' ? `${base}/job?tab=${next.jobTab ?? 'overview'}` : hasJobSection && (next.tab === 'money' || next.tab === 'files') ? `${base}/job?tab=${next.tab}` : `${base}/${next.tab}`
  const fix = next.act === 'complete' ? 'crews_done_job_open' : next.act === 'collect' ? 'paid_not_marked_collected' : undefined
  return (
    <Button asChild data-fix={fix} className={next.href ? 'file-bar-quiet flex-1 text-base lg:flex-none' : 'flex-1 text-base lg:flex-none'}>
      {next.href ? (
        // A full page load: the highlight (FixSpotlight) reads the address on arrival, also when Sales is already the page.
        <a href={next.href}>{next.label}{arrow}</a>
      ) : next.act && jobId ? (
        <JobActionLink href={to} jobId={jobId} action={next.act}>{next.label}{arrow}</JobActionLink>
      ) : (
        <Link href={to}>{next.label}{arrow}</Link>
      )}
    </Button>
  )
}

async function LaterStep({ later, tabs, base, hasJobSection, jobId, logCall }: { later: Promise<FileContext['next']>; tabs: FileContext['tabs']; base: string; hasJobSection: boolean; jobId?: string; logCall: boolean }) {
  const next = await later
  return <NextStep next={next && tabs.includes(next.tab) ? next : null} base={base} hasJobSection={hasJobSection} jobId={jobId} logCall={logCall} />
}

const squash = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase()
