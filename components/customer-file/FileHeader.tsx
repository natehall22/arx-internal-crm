import Link from 'next/link'
import { ChevronRight, ExternalLink, TriangleAlert } from 'lucide-react'

import { TradeChip as TradeDotChip } from '@/components/ui/trade-chip'
import FileActions from '@/components/customer-file/FileActions'
import ContactLine from '@/components/customer-file/ContactLine'
import OtherWorkList from '@/components/customer-file/OtherWorkList'
import { StatusPill } from '@/components/ui'
import RecordHeader from '@/components/record/RecordHeader'
import Stepper from '@/components/customer-file/Stepper'
import UnpinButton from '@/components/customer-file/UnpinButton'
import BuilderActions from '@/components/customer-file/BuilderActions'
import { categoryLabel } from '@/lib/categories'
import type { BuilderState } from '@/lib/builder-customer'
import { quoteHrefFor } from '@/lib/customer-file/quote-href'
import NotesSheetButton from '@/components/customer-file/NotesSheetButton'
import { BottomBar, ON_TAB_BAR } from '@/components/ui/bottom-bar'
import { Button } from '@/components/ui/button'
import type { FileContext } from '@/lib/customer-file/load'
import { currentStageSection, surfaceOfSection } from '@/lib/customer-file/sections'
import { builderBarOpts, builderLeads, fileBar } from '@/lib/customer-file/bar'

/** Identity card: who, where, which deal, where it stands, the one next step, pinned alerts. Contact, money and the records are on the page below. */
export default function FileHeader({ ctx, moreLinks = [], deleteDeal = false, phoneAdds = [], canSendForSignature = false, canEditCustomer = false, builder = null }: { ctx: FileContext; /** More-menu links (the lead behind this deal). */ moreLinks?: Array<{ key: string; label: string; href: string }>; /** Delete deal in More (canDeleteDeal). */ deleteDeal?: boolean; /** The add buttons on the Property card are hidden on a phone and listed in More instead. */ phoneAdds?: Array<'add-property' | 'new-deal'>; canSendForSignature?: boolean; canEditCustomer?: boolean; /** A builder customer (lib/customer-file/builder-state.ts): lots first. Null = the homeowner header, unchanged. */ builder?: BuilderState | null }) {
  const { customer, deal, deals, job, stages, pinned } = ctx
  const bar = fileBar(ctx, builderBarOpts(ctx, builder))
  // The same people the notes route offers pinning to.
  const canPin = ctx.viewer.ownerLike || ctx.viewer.jobEdit || ctx.viewer.managerLike
  // A builder's deal with no pipeline of its own: the lots path replaces the homeowner stepper and next step (its quote is a one-off, under More). A deal that has its own pipeline keeps all of it.
  const leads = builderLeads(ctx, builder)
  const quoteHref = leads ? quoteHrefFor(ctx) : null
  const base = `/c/${customer.id}/d/${deal.id}`
  const maps = deal.address_text || customer.address_text
  const dealAddressDiffers = !!deal.address_text && !!customer.address_text && squash(deal.address_text) !== squash(customer.address_text)
  return (
    <RecordHeader
      back={{ href: '/customers', label: 'Customers' }}
      name={customer.name || 'Customer'}
      dataFix={deal.lead_id ? `lead:${deal.lead_id}` : undefined}
      badges={
        <>
          {job ? (
            <>
              <StatusPill domain="job" value={job.status} />
              <span className="text-ui-sm font-semibold tabular-nums text-ink">Job {job.job_number}</span>
            </>
          ) : deal.status ? (
            <StatusPill domain="opportunity" value={deal.status} />
          ) : null}
          {builder ? <TradeDotChip kind="category" slug={ctx.category} list={ctx.categories} data-testid="category-chip">{categoryLabel(ctx.category, ctx.categories)}</TradeDotChip> : null}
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
          {deals.length > 1 && (
            <nav aria-label="Deals" className="flex max-w-full gap-2 overflow-x-auto">
              {deals.map((d) => (
                <Link key={d.id} href={`/c/${customer.id}/d/${d.id}`} aria-current={d.id === deal.id ? 'page' : undefined} className={`inline-flex min-h-tap shrink-0 items-center rounded-ui border px-3 text-ui-sm ${d.id === deal.id ? 'border-accent bg-accent-soft font-semibold text-ink' : 'border-surface-line text-ink'}`}>
                  {(d.address_text || 'Deal').slice(0, 28)} · {new Date(d.created_at).getFullYear()}
                </Link>
              ))}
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
          extraItems={[...(quoteHref ? [{ key: 'start-quote', label: `Start ${ctx.proposalWord.toLowerCase()}`, href: quoteHref }] : []), ...moreLinks]}
          phoneAdds={phoneAdds}
          deleteDeal={deleteDeal}
        />
      }
    >
      <OtherWorkList lines={ctx.otherWork} />

      {/* Where it stands, then the ONE next step. Phone: the bottom bar holds Notes (full-height sheet) and the next step; from
          lg up Notes is the side rail and the next step sits beside the steps. */}
      <div className="flex flex-col gap-3 border-t border-surface-line pt-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          {builder && leads ? <p className="text-ui-sm font-semibold text-ink" data-testid="builder-progress">{builder.progressLine}</p> : <Stepper ctx={ctx} base={base} />}
        </div>
        {bar.show && (
          <BottomBar nav inlineAt="lg" className={`${ON_TAB_BAR} shrink-0 lg:pt-0 ${bar.next || builder?.lots ? '' : 'lg:hidden'}`}>
            {bar.notes && <NotesSheetButton customerId={customer.id} dealId={deal.id} canSeeMoney={ctx.canViewJobBilling} surface={surfaceOfSection(currentStageSection(stages, ctx.landing))} />}
            {bar.next?.waiting ? (
              <p className="flex min-h-tap flex-1 items-center justify-center text-ui-base font-semibold text-ink lg:flex-none">{bar.next.label}</p>
            ) : bar.next ? (
              <Button asChild className={bar.next.href ? 'file-bar-quiet flex-1 lg:flex-none' : 'flex-1 lg:flex-none'}>
                {bar.next.href ? (
                  // A full page load: the highlight (FixSpotlight) reads the address on arrival, also when Sales is already the page.
                  <a href={bar.next.href}>{bar.next.label}<ChevronRight aria-hidden="true" className="ml-1 h-4 w-4" strokeWidth={2} /></a>
                ) : (
                  <Link href={`${base}/${bar.next.tab}`}>{bar.next.label}<ChevronRight aria-hidden="true" className="ml-1 h-4 w-4" strokeWidth={2} /></Link>
                )}
              </Button>
            ) : null}
            {builder?.lots ? (
              // Beside the deal's own next step it is the second button (secondary). Sending an agreement is per development, on each row of the Developments card.
              <BuilderActions customerId={builder.customerId} lots={builder.lots} secondary={!!bar.next} />
            ) : null}
          </BottomBar>
        )}
      </div>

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

const squash = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase()
