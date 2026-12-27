'use client'

import { ArrowDown, ArrowUp, X } from 'lucide-react'
import type { ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/field'
import { cn } from '@/lib/cn'

/** The table's columns from 640px: item, qty, unit, rate, amount, move and remove. The add row under it uses the same ones. */
export const LINE_COLUMNS = 'sm:grid-cols-[minmax(0,1fr)_4.5rem_3.25rem_4.75rem_5.75rem_4.75rem] min-[1360px]:grid-cols-[minmax(0,1fr)_4.75rem_3.75rem_5.25rem_6rem_4.75rem]'
/** Even digits on the right, no browser spinner over them. */
export const NUMBER_BOX = 'px-2 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none'

export type QuoteLineRow = {
  id: string
  name: string
  description?: string | null
  unit: string
  /** The rate as shown in its column, and in words under the name on a phone ("$85.00 per yard"). */
  rate: string
  rateWords: string
  amount: string
  /** An option the customer may tick: whether it starts in the total. */
  option?: 'in' | 'out' | null
  /** The quantity as text only (a percent line, the automatic charge). */
  qtyText?: string
  qty?: { value: string; min: number; step: number | 'any'; onChange: (raw: string) => void; onBlur: () => void; onLess?: () => void; onMore?: () => void }
  /** Under the line: a price note, warnings, then the Taxable / Customer can choose switches. */
  note?: ReactNode
  switches?: ReactNode
  onUp?: () => void
  onDown?: () => void
  onRemove?: () => void
}

/**
 * The lines on a quote: an estimating table on a computer, one card per line on a phone. It draws and reports taps only: every price, total
 * and rule comes from the builder.
 */
export default function QuoteLines({ rows, label }: { rows: readonly QuoteLineRow[]; label: string }) {
  if (rows.length === 0) return null
  return (
    <div>
      <div aria-hidden="true" className={cn('hidden gap-2 border-b border-surface-line pb-1.5 text-ui-sm font-semibold text-ink-muted sm:grid', LINE_COLUMNS)}>
        <span>Item</span><span className="pr-2 text-right">Qty</span><span>Unit</span><span className="text-right">Rate</span><span className="text-right">Amount</span><span />
      </div>
      <ul aria-label={label} className="divide-y divide-surface-line">
        {rows.map((r) => (
          <li key={r.id} data-testid="item-row" className={cn('grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 py-2.5 sm:py-1.5', LINE_COLUMNS)}>
            <div className="min-w-0 self-start sm:self-center">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold text-ink">
                <span className="min-w-0 break-words">{r.name}</span>
                {r.option ? <Badge tone={r.option === 'in' ? 'success' : 'info'} className="min-h-6 font-semibold">{r.option === 'in' ? 'Option · in total' : 'Option · not in total'}</Badge> : null}
              </p>
              {r.description ? <p className="line-clamp-2 text-ui-sm text-ink-muted">{r.description}</p> : null}
              <p className="text-ui-sm text-ink-muted sm:hidden">{r.rateWords}</p>
            </div>
            <span className="self-start whitespace-nowrap text-right font-semibold tabular-nums text-ink sm:order-1 sm:self-center">{r.amount}</span>
            <div className="flex items-center gap-1">
              {r.qty ? (
                <>
                  {r.qty.onLess ? <button type="button" aria-label={`Less ${r.name}`} onClick={r.qty.onLess} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-lg text-ink sm:hidden">−</button> : null}
                  <Input type="number" inputMode="decimal" min={r.qty.min} step={r.qty.step} aria-label={`Quantity of ${r.name}`} value={r.qty.value} onChange={(e) => r.qty?.onChange(e.target.value)} onBlur={r.qty.onBlur} className={cn(NUMBER_BOX, 'w-20 sm:w-full', r.qty.onLess && 'max-sm:text-center')} />
                  {r.qty.onMore ? <button type="button" aria-label={`More ${r.name}`} onClick={r.qty.onMore} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-lg text-ink sm:hidden">+</button> : null}
                </>
              ) : <span className="text-ui-sm text-ink sm:w-full sm:pr-2 sm:text-right sm:text-ui-base sm:tabular-nums">{r.qtyText}</span>}
            </div>
            <span className="hidden break-words text-ui-sm text-ink sm:block">{r.unit}</span>
            <span className="hidden whitespace-nowrap text-right tabular-nums text-ink sm:block">{r.rate}</span>
            <div className="flex items-center justify-end sm:order-2">
              <span className="flex sm:flex-col">
                {r.onUp || r.onDown ? (
                  <>
                    <button type="button" aria-label={`Move ${r.name} up`} disabled={!r.onUp} onClick={r.onUp} className="flex h-11 w-11 items-center justify-center rounded-ui text-ink hover:bg-inset disabled:invisible sm:h-[22px] sm:w-8"><ArrowUp aria-hidden="true" className="h-4 w-4" /></button>
                    <button type="button" aria-label={`Move ${r.name} down`} disabled={!r.onDown} onClick={r.onDown} className="hidden items-center justify-center rounded-ui text-ink hover:bg-inset disabled:invisible sm:flex sm:h-[22px] sm:w-8"><ArrowDown aria-hidden="true" className="h-4 w-4" /></button>
                  </>
                ) : null}
              </span>
              {r.onRemove ? <button type="button" aria-label={`Remove ${r.name}`} onClick={r.onRemove} className="flex h-11 w-11 items-center justify-center rounded-ui text-danger hover:bg-inset"><X aria-hidden="true" className="h-5 w-5" /></button> : null}
            </div>
            {r.note || r.switches ? <div className="col-span-full flex flex-col sm:order-3">{r.note}{r.switches}</div> : null}
          </li>
        ))}
      </ul>
    </div>
  )
}
