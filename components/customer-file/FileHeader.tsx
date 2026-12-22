import Link from 'next/link'

import FileActions from '@/components/customer-file/FileActions'
import { Badge, StatusPill } from '@/components/ui'
import Stepper from '@/components/customer-file/Stepper'
import BuilderActions from '@/components/customer-file/BuilderActions'
import { categoryLabel } from '@/lib/categories'
import type { BuilderState } from '@/lib/builder-customer'
import { quoteHrefFor } from '@/lib/customer-file/quote-href'
import NotesSheetButton from '@/components/customer-file/NotesSheetButton'
import { BottomBar } from '@/components/ui/bottom-bar'
import { Button } from '@/components/ui/button'
import { describeLastContact, type LastContact } from '@/lib/customer-last-contact'
import type { FileContext } from '@/lib/customer-file/load'
import { currentStageSection, surfaceOfSection } from '@/lib/customer-file/sections'
import { builderBarOpts, builderLeads, fileBar } from '@/lib/customer-file/bar'
import { TAB_LABELS } from '@/lib/customer-file/access'

/** Sticky identity block: who, where, how to reach them, which deal, where the deal stands, what's next, pinned alerts. */
/** `lastContact`: undefined = don't show the line (roofing); null = show "No contact logged". */
export default function FileHeader({ ctx, canSendForSignature = false, canEditCustomer = false, lastContact, builder = null, propertyAdd = null }: { ctx: FileContext; /** "+ Add property" (+ "N properties") beside the address: PropertyHeaderAdd, built by the layout (null = not for this viewer / company). */ propertyAdd?: React.ReactNode; canSendForSignature?: boolean; canEditCustomer?: boolean; lastContact?: LastContact | null; /** A builder customer (lib/customer-file/builder-state.ts): lots first. Null = the homeowner header, unchanged. */ builder?: BuilderState | null }) {
  const { customer, deal, deals, job, stages, pinned } = ctx
  const bar = fileBar(ctx, builderBarOpts(ctx, builder))
  // A builder's deal with no pipeline of its own: the lots path replaces the homeowner stepper and next step (its quote is a one-off, under More). A deal that has its own pipeline keeps all of it.
  const leads = builderLeads(ctx, builder)
  const quoteHref = leads ? quoteHrefFor(ctx) : null
  const base = `/c/${customer.id}/d/${deal.id}`
  const maps = deal.address_text || customer.address_text
  return (
    <div className="border-b border-surface-line bg-surface">
      <div className="mx-auto max-w-7xl px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="break-words text-ui-xl font-bold text-ink">{customer.name || 'Customer'}</h1>
            {builder ? <Badge tone="info" data-testid="category-chip" className="mt-1">{categoryLabel(ctx.category, ctx.categories)}</Badge> : null}
            {lastContact !== undefined && <p className="text-ui-sm font-semibold text-ink">Last contact: {describeLastContact(lastContact)}</p>}
            {maps && (
              <a href={`https://maps.google.com/?q=${encodeURIComponent(maps)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-tap items-center break-words text-ui-base text-brand-800 underline">
                {maps}
              </a>
            )}
            {propertyAdd}
          </div>
          <FileActions
            customer={customer}
            deal={{ id: deal.id, address_text: deal.address_text, lead_id: deal.lead_id }}
            surface={job ? 'job' : 'overview'}
            canEditCustomer={canEditCustomer}
            canSendForm={canSendForSignature}
            extraItems={quoteHref ? [{ key: 'start-quote', label: `Start ${ctx.proposalWord.toLowerCase()}`, href: quoteHref }] : []}
          />
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2 text-ui-sm text-ink-muted">
          {deals.length > 1 && (
            <nav aria-label="Deals" className="flex flex-wrap gap-1">
              {deals.map((d) => (
                <Link key={d.id} href={`/c/${customer.id}/d/${d.id}`} aria-current={d.id === deal.id ? 'page' : undefined} className={`inline-flex min-h-tap items-center rounded-ui border px-3 text-ui-sm ${d.id === deal.id ? 'border-brand-700 bg-brand-50 font-semibold text-ink' : 'border-surface-line text-ink'}`}>
                  {(d.address_text || 'Deal').slice(0, 28)} · {new Date(d.created_at).getFullYear()}
                </Link>
              ))}
            </nav>
          )}
          {ctx.otherWork?.length ? (
            // A closer's view: other reps' work on this customer exists, nothing more (no link, amount, status or date).
            <ul aria-label="Other work" className="flex flex-wrap gap-1" data-testid="other-work">
              {ctx.otherWork.map((line, i) => (
                <li key={i} className="inline-flex min-h-tap items-center rounded-ui border border-surface-line bg-surface-subtle px-3 text-ui-sm text-ink">
                  {line}
                </li>
              ))}
            </ul>
          ) : null}
          {job && (
            <>
              <span className="font-semibold text-ink">Job {job.job_number}</span>
              <StatusPill domain="job" value={job.status} />
            </>
          )}
        </div>

        {builder && leads ? <p className="mt-2 text-ui-sm font-semibold text-ink" data-testid="builder-progress">{builder.progressLine}</p> : <Stepper ctx={ctx} base={base} />}
        {/* Phone: the ONE bottom bar holds Notes (full-height sheet) and the ONE next step; from lg up Notes is the side rail and the
            next step sits inline here. No next step on desktop = nothing to show. */}
        {bar.show && (
          <BottomBar nav inlineAt="lg" className={`lg:pt-2 ${bar.next || builder?.lots ? '' : 'lg:hidden'}`}>
            {bar.notes && <NotesSheetButton customerId={customer.id} dealId={deal.id} canSeeMoney={ctx.canViewJobBilling} surface={surfaceOfSection(currentStageSection(stages, ctx.landing))} />}
            {bar.next && (
              <Button asChild className="flex-1 lg:flex-none">
                <Link href={`${base}/${bar.next.tab}`}>{bar.next.label} ▸</Link>
              </Button>
            )}
            {builder?.lots ? (
              // Beside the deal's own next step it is the second button (secondary). Sending an agreement is per development, on each row of the Developments card.
              <BuilderActions customerId={builder.customerId} lots={builder.lots} secondary={!!bar.next} />
            ) : null}
          </BottomBar>
        )}

        {pinned.length > 0 && (
          <ul aria-label="Pinned alerts" className="mt-2 space-y-1">
            {pinned.slice(0, 3).map((p) => (
              <li key={p.id} className="rounded-ui border-l-4 border-amber-600 bg-amber-50 px-3 py-2 text-ui-sm font-semibold text-ink">⚠ {p.body}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
