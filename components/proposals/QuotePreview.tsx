'use client'

import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/cn'
import { quoteHeaderStyle } from '@/lib/company-look'
import { formatMoney, formatPhone } from '@/lib/format'
import { shouldShowOnlyTotalInvestment } from '@/lib/proposal-pricing-visibility'

export type PreviewLine = { id: string; name: string; detail: string; description?: string; amount?: string }

export type QuotePreviewProps = {
  form: { title: string; accent_color: string; customer_name: string; customer_address: string; customer_phone: string; customer_email: string; scope_of_work: string; financing_available: boolean; financing_term_months: number; financing_rate: number }
  /** The company's name and color: what the customer knows the company by. */
  company?: string
  companyColor?: string
  totals: { subtotal: number; discountAmount: number; total: number }
  /** The total the customer sees (financing included). */
  total: number
  /** False = nothing on the quote has a price yet: say so, never $0. */
  priced: boolean
  taxRows: ReadonlyArray<{ label: string; amount: number }>
  monthlyPayment: number
  /** The lines the customer reads, as their page or PDF names them. `amount` only when the company shows line prices. */
  included: ReadonlyArray<PreviewLine>
  /** Lines the customer may tick (online approval), with whether each starts in the total. */
  options: ReadonlyArray<PreviewLine & { inTotal: boolean }>
  /** The company shows a price per line, so the customer also sees a subtotal. */
  linePrices: boolean
  recurring: ReadonlyArray<{ id: string; name: string; price: string; termMonths?: number | null }>
  /** Only recurring services: no one-time total. */
  recurringOnly: boolean
  /** Before the lines are priced (roofing type): the one answer the bar gives too. */
  estimate?: string | null
  /** Beside the editing area on a computer: the same preview, one column. */
  side?: boolean
}

/** What the customer is shown, drawn from the builder's own numbers as they stand: no request, no maths of its own. The Review step and the side of every other step use this one. */
export default function QuotePreview({ form, company, companyColor, totals, total, priced, taxRows, monthlyPayment, included, options, linePrices, recurring, recurringOnly, estimate, side = false }: QuotePreviewProps) {
  return (
    <Card className="min-w-0 overflow-hidden p-0" data-testid="quote-preview">
      {/* Header */}
      <div 
        className={side ? 'px-5 py-4' : 'p-5'}
        style={quoteHeaderStyle(form.accent_color, companyColor)}
        data-testid="quote-header"
      >
        {company ? <p className="font-semibold">{company}</p> : null}
        <h2 className="break-words text-ui-xl font-bold">{form.title}</h2>
        <p>Prepared for {form.customer_name}</p>
      </div>

      {/* Content */}
      <div className="p-5">
        <div className={cn('mb-4 grid grid-cols-1 gap-4', !side && 'sm:grid-cols-2 sm:gap-8')}>
          <div>
            <h3 className="text-sm font-medium text-ink mb-2">Customer</h3>
            <p className="font-medium text-ink">{form.customer_name}</p>
            <p className="text-ink">{form.customer_address}</p>
            {form.customer_phone && <p className="text-ink">{formatPhone(form.customer_phone)}</p>}
            {form.customer_email && <p className="text-ink">{form.customer_email}</p>}
          </div>
          <div className={side ? undefined : 'sm:text-right'}>
            <h3 className="text-sm font-medium text-ink mb-2">{recurringOnly ? 'Recurring' : estimate ? 'Estimated base' : 'Project Total'}</h3>
            {/* A plan / package-only quote has no one-time total: show what the customer pays a month (or visit / year) instead of $0. */}
            {recurringOnly ? (
              <p data-testid="preview-recurring-total" className="text-ui-value font-bold tabular-nums text-ink">
                {recurring.map((l) => l.price).join(' + ')}
              </p>
            ) : (
            <p className="text-ui-value font-bold tabular-nums text-ink">
              {estimate ?? (priced ? formatMoney(total) : 'No price yet')}
            </p>
            )}
            {form.financing_available && (
              <p className="text-ink mt-1">
                or {formatMoney(monthlyPayment)}/mo for {form.financing_term_months} months
              </p>
            )}
          </div>
        </div>

        {/* Scope of Work */}
        {form.scope_of_work && (
          <div className="mb-4">
            <h3 className="text-ui-lg font-semibold text-ink mb-1">Scope of Work</h3>
            <p className="text-ink whitespace-pre-wrap">{form.scope_of_work}</p>
          </div>
        )}

        {included.length > 0 ? <Lines title="Included" lines={included} /> : null}
        {options.length > 0 ? <Lines title="Optional extras" lines={options} /> : null}

        {/* No total to sum up while the price is only an estimate. */}
        {estimate ? null : <div className="rounded-box bg-inset p-4">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-ui-lg font-semibold text-ink">Investment Summary</h3>
            {side ? null : <Badge tone="info" className="max-sm:hidden">Customer View</Badge>}
          </div>
          {recurringOnly ? (
            <div className="space-y-2" data-testid="summary-recurring-only">
              {recurring.map((l) => (
                  <div key={l.id} className="flex justify-between gap-3 text-ink">
                    <span>{l.name}{l.termMonths ? ` · ${l.termMonths}-month term` : ''}</span>
                    <span className="text-right font-semibold">{l.price}</span>
                  </div>
              ))}
            </div>
          ) : (
          <div className="space-y-2">
            {priced && !shouldShowOnlyTotalInvestment(total, totals.total) && (<>
            {linePrices ? <div className="flex justify-between text-ink">
              <span>Subtotal</span>
              <span className="tabular-nums">{formatMoney((totals.subtotal || 0))}</span>
            </div> : null}
            {totals.discountAmount > 0 && (
              <div className="flex justify-between text-ink">
                <span>Discount</span>
                <span className="tabular-nums">-{formatMoney((totals.discountAmount || 0))}</span>
              </div>
            )}
            {taxRows.map((row, i) => (
              <div key={`${i}-${row.label}`} className="flex justify-between text-ink">
                <span>{row.label}</span>
                <span className="tabular-nums">{formatMoney((row.amount || 0))}</span>
              </div>
            ))}
            </>)}
            <div className="flex flex-wrap justify-between gap-x-3 border-t pt-2 text-ui-lg font-bold text-ink">
              <span>Total Investment</span>
              <span className="ml-auto whitespace-nowrap tabular-nums">
                {priced ? formatMoney(total || 0) : 'No price yet'}
              </span>
            </div>
          </div>
          )}
          {!recurringOnly && recurring.length > 0 && (
            <div className="mt-4 space-y-2 border-t pt-3" data-testid="summary-recurring">
              <h4 className="font-semibold text-ink">Recurring service (billed separately)</h4>
              {recurring.map((l) => (
                  <div key={l.id} className="flex justify-between gap-3 text-ink">
                    <span>{l.name}{l.termMonths ? ` · ${l.termMonths}-month term` : ''}</span>
                    <span className="text-right font-semibold">{l.price}</span>
                  </div>
              ))}
            </div>
          )}
        </div>}

        {/* Financing */}
        {form.financing_available && (
          <div className="mt-4 rounded-box bg-inset p-4">
            <h3 className="text-ui-lg font-semibold text-ink mb-2">Financing Available</h3>
            <p className="text-ink">
              As low as <span className="font-bold text-ui-xl">{formatMoney(monthlyPayment)}</span>/month
            </p>
            <p className="text-sm text-ink mt-1">
              {form.financing_term_months} months at {form.financing_rate}% APR
            </p>
          </div>
        )}
      </div>
    </Card>
  )
}

function Lines({ title, lines }: { title: string; lines: ReadonlyArray<PreviewLine & { inTotal?: boolean }> }) {
  return (
    <section aria-label={title} className="mb-4 text-ink">
      <h3 className="mb-1 text-sm font-medium">{title}</h3>
      <ul className="divide-y divide-surface-line border-y border-surface-line">
        {lines.map((l) => (
          <li key={l.id} className="flex justify-between gap-3 py-1.5">
            <span className="min-w-0 break-words">
              {l.name}
              {l.detail && l.amount ? <span className="block text-ui-sm">{l.detail}</span> : null}
              {l.description ? <span className="block text-ui-sm">{l.description}</span> : null}
              {/* Staff only: the customer sees a tick box here. */}
              {l.inTotal === undefined ? null : <span className="block text-ui-sm text-ink-muted">Staff: {l.inTotal ? 'in total' : 'not in total'}</span>}
            </span>
            <span className="shrink-0 whitespace-nowrap text-right tabular-nums">{l.amount ?? l.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
