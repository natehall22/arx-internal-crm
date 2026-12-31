'use client'

import { ArrowDown, ArrowUp, ChevronDown, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/field'
import { cn } from '@/lib/cn'

/** The columns from 1024px: item, quantity, unit price, total (move and remove sit under the total, so the name keeps its room). The header, every line and the total row use this one set. */
const LINE_COLUMNS = 'lg:grid-cols-[minmax(0,1fr)_8.5rem_6rem_8.25rem]'
/** Even digits on the right, no browser spinner over them. */
export const NUMBER_BOX = 'px-2 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none'

/** A price in a box: a real 0 reads 0.00; a finer rate (0.004 a square foot) is never rounded away. */
export const priceText = (n: number) => (Math.abs(n * 100 - Math.round(n * 100)) < 1e-7 ? n.toFixed(2) : String(n))

export type QuoteLineRow = {
  id: string
  name: string
  description?: string | null
  unit: string
  rate: string
  amount: string
  /** Said instead of, or under, a $0 amount: 'Included' (part of the main price) or 'No price'. */
  zero?: 'Included' | 'No price' | null
  /** An option the customer may tick: whether it starts in the total. */
  option?: 'in' | 'out' | null
  /** The quantity as text only (a percent line, the automatic charge). */
  qtyText?: string
  qty?: { value: string; min: number; step: number | 'any'; onChange: (raw: string) => void; onBlur: () => void; onLess?: () => void; onMore?: () => void }
  /** Under the line: a price note, warnings, then the Taxable / Customer can choose switches. */
  note?: ReactNode
  switches?: ReactNode
  /** Phones fold the switches behind one button that names only what is not the usual ("Not taxed"). */
  differs?: readonly string[]
  /** A typed line's rate can be typed over in its column. */
  rateBox?: { value: string; onChange: (raw: string) => void; onBlur: () => void }
  onUp?: () => void
  onDown?: () => void
  onRemove?: () => void
}

/** A number that is only read stands as tall as a box, so the numbers line up across a row. */
const VALUE = 'flex min-h-tap items-center justify-end whitespace-nowrap text-ui-base tabular-nums text-ink'
/** A word over a number, on phones and tablets only: from 1024px the one header row says it. */
const SMALL_LABEL = 'block text-ui-sm leading-5 text-ink-muted lg:sr-only'
const ICON = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-ui hover:bg-inset disabled:opacity-25 disabled:hover:bg-transparent'
const STEP = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-lg text-ink max-[359px]:hidden lg:hidden'

/**
 * The lines on a quote: one header row and clean rows on a computer, one card per line on a phone or tablet. It draws and reports taps
 * only: every price, total and rule comes from the builder.
 */
export default function QuoteLines({ rows, label, total }: { rows: readonly QuoteLineRow[]; label: string; total?: { label: string; value: string } }) {
  const [openId, setOpenId] = useState<string | null>(null)
  if (rows.length === 0) return null
  return (
    <div>
      <div aria-hidden="true" data-testid="lines-head" className={cn('hidden gap-x-2 border-b border-surface-line pb-1.5 text-ui-sm font-semibold text-ink lg:grid', LINE_COLUMNS)}>
        <span>Item</span>
        <span className="text-right">Quantity</span>
        <span className="text-right">Unit price</span>
        <span className="text-right">Total</span>
      </div>
      <ul aria-label={label} className="flex flex-col gap-2 lg:gap-0 lg:divide-y lg:divide-surface-line">
        {rows.map((r) => (
          <li key={r.id} data-testid="item-row" className={cn('grid grid-cols-[minmax(0,1fr)_auto] content-start items-start gap-x-2 gap-y-1 rounded-ui border border-surface-line p-3 lg:rounded-none lg:border-0 lg:px-0 lg:py-2.5', LINE_COLUMNS)}>
            <p className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-semibold text-ink lg:col-start-1 lg:row-start-1 lg:min-h-tap">
              <span className="min-w-0 break-words">{r.name}</span>
              {r.option ? <Badge tone={r.option === 'in' ? 'success' : 'info'} className="min-h-6 font-semibold">{r.option === 'in' ? 'Option · in total' : 'Option · not in total'}</Badge> : null}
            </p>
            <div data-testid="line-total" className="text-right font-semibold tabular-nums text-ink lg:col-start-4 lg:row-start-1 lg:flex lg:min-h-tap lg:flex-col lg:items-end lg:justify-center">
              {r.zero === 'Included'
                ? <span className="whitespace-nowrap">Included</span>
                : <span className="block whitespace-nowrap">{r.amount}</span>}
              {r.zero === 'No price' ? <span className="block whitespace-nowrap text-ui-sm text-amber-800">No price</span> : null}
            </div>
            {r.description || r.switches ? (
              <div className="col-span-full min-w-0 lg:col-span-3 lg:col-start-1 lg:row-start-2">
                {r.description ? <p className="whitespace-pre-line break-words text-ui-sm text-ink">{r.description}</p> : null}
                {r.switches ? <div className="max-lg:hidden">{r.switches}</div> : null}
              </div>
            ) : null}
            {/* Phone: quantity and price on one row. From 1024px they are the table's own columns. */}
            <div className="col-span-full flex flex-wrap items-end gap-x-3 gap-y-2 lg:contents">
              <div className="min-w-0 lg:col-start-2 lg:row-start-1">
                {r.qty ? (
                  <>
                    <span className={SMALL_LABEL}>Qty</span>
                    <div className="flex items-center gap-1">
                      {r.qty.onLess ? <button type="button" aria-label={`Less ${r.name}`} onClick={r.qty.onLess} className={STEP}>−</button> : null}
                      <div className="flex w-36 min-w-0 items-center rounded-ui border border-surface-line bg-surface focus-within:ring-2 focus-within:ring-accent lg:w-full">
                        <Input type="number" inputMode="decimal" min={r.qty.min} step={r.qty.step} aria-label={`Quantity of ${r.name}`} value={r.qty.value} onChange={(e) => r.qty?.onChange(e.target.value)} onBlur={r.qty.onBlur} className={cn(NUMBER_BOX, 'min-w-[4.5rem] flex-1 border-0 bg-transparent px-1.5 focus-visible:ring-0')} />
                        <span data-testid="qty-unit" className="max-w-[4.5rem] break-words pr-2 text-ui-sm leading-4 text-ink">{r.unit}</span>
                      </div>
                      {r.qty.onMore ? <button type="button" aria-label={`More ${r.name}`} onClick={r.qty.onMore} className={STEP}>+</button> : null}
                    </div>
                  </>
                ) : r.qtyText ? <span className="flex min-h-tap items-center text-ui-sm text-ink lg:justify-end lg:text-right">{r.qtyText}</span> : null}
              </div>
              {/* Beside the − and + boxes a phone has no room: the price takes its own line, word on the left, number on the right. */}
              <div className={cn('min-w-0 text-right lg:col-start-3 lg:row-start-1 lg:ml-0 lg:block lg:w-auto', r.qty?.onMore ? 'flex w-full items-center justify-between gap-3' : cn('ml-auto', r.rateBox && 'w-28'), r.zero === 'Included' && 'hidden lg:hidden')}>
                <span className={SMALL_LABEL}>{r.unit === 'percent' ? 'Percent' : 'Unit price'}</span>
                {r.rateBox
                  ? <Input type="number" inputMode="decimal" min={0} step="0.01" data-rate aria-label={`Rate of ${r.name}`} value={r.rateBox.value} onChange={(e) => r.rateBox?.onChange(e.target.value)} onBlur={r.rateBox.onBlur} className={cn(NUMBER_BOX, 'px-1.5', r.qty?.onMore && 'max-lg:w-28')} />
                  : <span className={VALUE}>{r.rate}</span>}
              </div>
            </div>
            {r.switches ? (
              <button type="button" aria-expanded={openId === r.id} aria-label={`Options for ${r.name}`} onClick={() => setOpenId((o) => (o === r.id ? null : r.id))} className="col-start-1 flex min-h-tap items-center gap-1 justify-self-start text-left text-ui-sm font-semibold text-ink lg:hidden">
                Options{r.differs?.length ? ` · ${r.differs.join(', ')}` : ''}<ChevronDown aria-hidden="true" className={cn('h-4 w-4 shrink-0', openId === r.id && 'rotate-180')} />
              </button>
            ) : null}
            {/* Move and remove: always the same three places, so nothing floats from line to line. */}
            <div className="col-start-2 flex items-center justify-end lg:col-start-4 lg:row-start-2 lg:self-start">
              {r.onUp || r.onDown ? (
                <>
                  <button type="button" aria-label={`Move ${r.name} up`} disabled={!r.onUp} onClick={r.onUp} className={cn(ICON, 'text-ink')}><ArrowUp aria-hidden="true" className="h-4 w-4" /></button>
                  <button type="button" aria-label={`Move ${r.name} down`} disabled={!r.onDown} onClick={r.onDown} className={cn(ICON, 'text-ink')}><ArrowDown aria-hidden="true" className="h-4 w-4" /></button>
                </>
              ) : null}
              {r.onRemove ? <button type="button" aria-label={`Remove ${r.name}`} title="Remove" onClick={r.onRemove} className={cn(ICON, 'text-danger')}><Trash2 aria-hidden="true" className="h-5 w-5" /></button> : <span className="w-11" />}
            </div>
            {r.switches && openId === r.id ? <div className="col-span-full lg:hidden">{r.switches}</div> : null}
            {r.note ? <div className="col-span-full flex flex-col lg:row-start-3">{r.note}</div> : null}
          </li>
        ))}
      </ul>
      {total ? (
        <div data-testid="lines-total" className={cn('mt-2 flex items-baseline justify-between gap-3 border-t-2 border-surface-line px-3 py-2.5 font-semibold text-ink lg:mt-0 lg:grid lg:gap-x-2 lg:px-0', LINE_COLUMNS)}>
          <span className="lg:col-span-3 lg:text-right">{total.label}</span>
          <span className="whitespace-nowrap text-right text-ui-lg tabular-nums lg:col-start-4">{total.value}</span>
        </div>
      ) : null}
    </div>
  )
}
