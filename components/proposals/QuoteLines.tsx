'use client'

import { ArrowDown, ArrowUp, ChevronDown, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/field'
import { cn } from '@/lib/cn'

/** The table's columns from 640px: item, qty, unit, rate, amount, move and remove. The add row under it uses the same ones. */
export const LINE_COLUMNS = 'sm:grid-cols-[minmax(0,1fr)_4.5rem_3.25rem_5.75rem_5.75rem_4.75rem] min-[1360px]:grid-cols-[minmax(0,1fr)_4.75rem_3.75rem_6.25rem_6rem_4.75rem]'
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

/** The word over each number on every line, so a row is read without looking up to a header. */
const LABEL = 'block text-ui-sm leading-5 text-ink-muted'
/** A number that is only read stands as tall as a box, so the words and the numbers line up across a row. */
const VALUE = 'flex min-h-tap items-center text-ui-base tabular-nums text-ink'

/**
 * The lines on a quote: an estimating table on a computer, one card per line on a phone. It draws and reports taps only: every price, total
 * and rule comes from the builder.
 */
export default function QuoteLines({ rows, label }: { rows: readonly QuoteLineRow[]; label: string }) {
  const [openId, setOpenId] = useState<string | null>(null)
  if (rows.length === 0) return null
  return (
    <div>
      <ul aria-label={label} className="divide-y divide-surface-line">
        {rows.map((r) => (
          <li key={r.id} data-testid="item-row" className={cn('grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 py-2.5 sm:items-end sm:py-1', LINE_COLUMNS)}>
            <div className="min-w-0 self-start sm:self-center">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold text-ink">
                <span className="min-w-0 break-words">{r.name}</span>
                {r.option ? <Badge tone={r.option === 'in' ? 'success' : 'info'} className="min-h-6 font-semibold">{r.option === 'in' ? 'Option · in total' : 'Option · not in total'}</Badge> : null}
              </p>
              {r.description ? <p className="line-clamp-2 text-ui-sm text-ink-muted sm:line-clamp-1" title={r.description}>{r.description}</p> : null}
              {r.switches ? <div className="max-sm:hidden">{r.switches}</div> : null}
            </div>
            <span className="self-start whitespace-nowrap text-right font-semibold tabular-nums text-ink sm:order-1 sm:flex sm:min-h-tap sm:items-center sm:justify-end sm:self-end">{r.amount}</span>
            {/* Phone: quantity, unit and rate on one row under the name. From 640px they are the table's own columns. */}
            <div className="col-span-full flex items-end gap-2 sm:contents">
              <div className="min-w-0">
                <span className={cn(LABEL, 'sm:pr-2 sm:text-right')}>Qty</span>
                <div className="flex items-center gap-1">
                  {r.qty ? (
                    <>
                      {r.qty.onLess ? <button type="button" aria-label={`Less ${r.name}`} onClick={r.qty.onLess} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-lg text-ink max-[359px]:hidden sm:hidden">−</button> : null}
                      <Input type="number" inputMode="decimal" min={r.qty.min} step={r.qty.step} aria-label={`Quantity of ${r.name}`} value={r.qty.value} onChange={(e) => r.qty?.onChange(e.target.value)} onBlur={r.qty.onBlur} className={cn(NUMBER_BOX, 'w-16 sm:w-full', r.qty.onLess && 'max-sm:text-center')} />
                      {r.qty.onMore ? <button type="button" aria-label={`More ${r.name}`} onClick={r.qty.onMore} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-lg text-ink max-[359px]:hidden sm:hidden">+</button> : null}
                    </>
                  ) : <span className="flex min-h-tap items-center text-ui-sm text-ink sm:w-full sm:justify-end sm:pr-2 sm:text-right">{r.qtyText}</span>}
                </div>
              </div>
              <div className="min-w-0">
                <span className={LABEL}>Unit</span>
                <span className={cn(VALUE, 'break-words text-ui-sm')}>{r.unit}</span>
              </div>
              <div className={cn('min-w-0 max-sm:ml-auto max-sm:text-right', r.rateBox && 'max-sm:w-28')}>
                <span className={cn(LABEL, 'whitespace-nowrap sm:text-right')}>{r.unit === 'percent' ? 'Percent' : 'Unit price'}</span>
                {r.rateBox
                  ? <Input type="number" inputMode="decimal" min={0} step="0.01" data-rate aria-label={`Rate of ${r.name}`} value={r.rateBox.value} onChange={(e) => r.rateBox?.onChange(e.target.value)} onBlur={r.rateBox.onBlur} className={cn(NUMBER_BOX, 'px-1.5')} />
                  : <span className={cn(VALUE, 'justify-end whitespace-nowrap')}>{r.rate}</span>}
              </div>
            </div>
            {r.switches ? (
              <button type="button" aria-expanded={openId === r.id} aria-label={`Options for ${r.name}`} onClick={() => setOpenId((o) => (o === r.id ? null : r.id))} className="flex min-h-tap items-center gap-1 justify-self-start text-left text-ui-sm font-semibold text-ink sm:hidden">
                Options{r.differs?.length ? ` · ${r.differs.join(', ')}` : ''}<ChevronDown aria-hidden="true" className={cn('h-4 w-4 shrink-0', openId === r.id && 'rotate-180')} />
              </button>
            ) : null}
            {r.switches && openId === r.id ? <div className="col-span-full sm:hidden">{r.switches}</div> : null}
            <div className="flex items-center justify-end sm:order-2">
              <span className="flex sm:flex-col">
                {r.onUp || r.onDown ? (
                  <>
                    <button type="button" aria-label={`Move ${r.name} up`} disabled={!r.onUp} onClick={r.onUp} className="flex h-11 w-11 items-center justify-center rounded-ui text-ink hover:bg-inset disabled:invisible sm:h-[22px] sm:w-8"><ArrowUp aria-hidden="true" className="h-4 w-4" /></button>
                    <button type="button" aria-label={`Move ${r.name} down`} disabled={!r.onDown} onClick={r.onDown} className="flex h-11 w-11 items-center justify-center rounded-ui text-ink hover:bg-inset disabled:invisible sm:h-[22px] sm:w-8"><ArrowDown aria-hidden="true" className="h-4 w-4" /></button>
                  </>
                ) : null}
              </span>
              {r.onRemove ? <button type="button" aria-label={`Remove ${r.name}`} onClick={r.onRemove} className="flex h-11 w-11 items-center justify-center rounded-ui text-danger hover:bg-inset"><X aria-hidden="true" className="h-5 w-5" /></button> : null}
            </div>
            {r.note ? <div className="col-span-full flex flex-col max-sm:order-5 sm:order-3">{r.note}</div> : null}
          </li>
        ))}
      </ul>
    </div>
  )
}
