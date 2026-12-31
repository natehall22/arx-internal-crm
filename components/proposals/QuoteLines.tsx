'use client'

import { ArrowDown, ArrowUp, ChevronDown, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/field'
import { cn } from '@/lib/cn'

/** The columns from 1024px: item, quantity, unit price, total, remove (two arrows while reordering). The header, every line and the total row use this one set. */
const LINE_COLUMNS = 'lg:grid-cols-[minmax(0,1fr)_8.5rem_7rem_7.25rem_2.75rem]'
const REORDER_COLUMNS = 'lg:grid-cols-[minmax(0,1fr)_8.5rem_7rem_7.25rem_5.5rem]'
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
const VALUE = 'flex min-h-tap items-center justify-end gap-1 whitespace-nowrap text-ui-base tabular-nums text-ink'
const ICON = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-ink hover:bg-inset disabled:opacity-25 disabled:hover:bg-transparent'
const STEP = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-lg text-ink max-[359px]:hidden lg:hidden'
/** A box drawn around an input and the words that belong to its number. */
const BOXED = 'flex items-center rounded-ui border border-surface-line bg-surface focus-within:ring-2 focus-within:ring-accent'

const withCommas = (v: string) => {
  const m = /^(-?)(\d+)(\.\d*)?$/.exec(v)
  return m ? `${m[1]}${m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${m[3] ?? ''}` : v
}

/** A number box that reads "12,000.55" until it is being typed in. It reports digits only, as a number box would. */
function NumberBox({ value, onValue, onBlur, className, fit, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: string; onValue: (raw: string) => void; /** As wide as its number. */ fit?: boolean }) {
  const [typing, setTyping] = useState(false)
  const shown = typing ? value : withCommas(value)
  return (
    <Input
      {...rest}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      value={shown}
      style={fit ? { width: `${Math.max(3, shown.length) + 1.5}ch` } : undefined}
      onFocus={() => setTyping(true)}
      onBlur={(e) => { setTyping(false); onBlur?.(e) }}
      onChange={(e) => { const raw = e.target.value.replace(/,/g, ''); if (/^-?\d*\.?\d*$/.test(raw)) onValue(raw) }}
      className={cn(NUMBER_BOX, className)}
    />
  )
}

/**
 * The lines on a quote: one header row and clean rows on a computer, short stacked lines on a phone or tablet. It draws and reports taps
 * only: every price, total and rule comes from the builder.
 */
export default function QuoteLines({ rows, label, total }: { rows: readonly QuoteLineRow[]; label: string; total?: { label: string; value: string } }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [reordering, setReordering] = useState(false)
  const movable = rows.filter((r) => r.onUp || r.onDown).length > 1
  const reorder = reordering && movable
  const columns = reorder ? REORDER_COLUMNS : LINE_COLUMNS
  const listRef = useRef<HTMLUListElement>(null)
  /** Which remove button was pressed, so the cursor stays there once its line is gone. */
  const removed = useRef<number | null>(null)
  useEffect(() => {
    const at = removed.current
    if (at === null) return
    removed.current = null
    const left = listRef.current?.querySelectorAll<HTMLElement>('[data-remove]') ?? []
    const next = left[Math.min(at, left.length - 1)] ?? document.querySelector<HTMLElement>('[data-step-heading]')
    next?.focus({ preventScroll: true })
  }, [rows.length])
  if (rows.length === 0) return null
  return (
    <div>
      <div aria-hidden="true" data-testid="lines-head" className={cn('hidden gap-x-2 border-b border-surface-line pb-1.5 text-ui-sm font-semibold text-ink lg:grid', columns)}>
        <span>Item</span>
        <span className="text-right">Quantity</span>
        <span className="text-right">Unit price</span>
        <span className="text-right">Total</span>
      </div>
      <ul ref={listRef} aria-label={label} className="divide-y divide-surface-line">
        {rows.map((r) => (
          <li key={r.id} data-testid="item-row" className={cn('grid grid-cols-[minmax(0,1fr)_auto_auto] content-start items-start gap-x-2 gap-y-1 py-2', columns)}>
            <p className="flex min-h-tap min-w-0 flex-wrap content-center items-center gap-x-2 gap-y-1 font-semibold text-ink lg:col-start-1 lg:row-start-1">
              <span className="min-w-0 break-words">{r.name}</span>
              {r.option ? <Badge tone={r.option === 'in' ? 'success' : 'info'} className="min-h-6 font-semibold">{r.option === 'in' ? 'Option · in total' : 'Option · not in total'}</Badge> : null}
            </p>
            <div data-testid="line-total" className="flex min-h-tap items-center justify-end text-right font-semibold tabular-nums text-ink lg:col-start-4 lg:row-start-1">
              <span className={cn('whitespace-nowrap', r.zero === 'No price' && 'text-amber-800')}>{r.zero ?? r.amount}</span>
            </div>
            {/* Remove, or the two arrows while reordering. */}
            <div className="flex min-h-tap items-center justify-end max-lg:-mr-2 lg:col-start-5 lg:row-start-1">
              {reorder ? (
                r.onUp || r.onDown ? (
                  <>
                    <button type="button" aria-label={`Move ${r.name} up`} disabled={!r.onUp} onClick={r.onUp} className={ICON}><ArrowUp aria-hidden="true" className="h-4 w-4" /></button>
                    <button type="button" aria-label={`Move ${r.name} down`} disabled={!r.onDown} onClick={r.onDown} className={ICON}><ArrowDown aria-hidden="true" className="h-4 w-4" /></button>
                  </>
                ) : null
              ) : r.onRemove ? (
                <button type="button" data-remove aria-label={`Remove ${r.name}`} title="Remove" onClick={(e) => { removed.current = Array.from(listRef.current?.querySelectorAll('[data-remove]') ?? []).indexOf(e.currentTarget); r.onRemove?.() }} className={ICON}><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
              ) : <span className="w-11" />}
            </div>
            {r.description || r.switches ? (
              <div className="col-span-full min-w-0 lg:col-span-3 lg:col-start-1 lg:row-start-2">
                {r.description ? <p className="whitespace-pre-line break-words text-ui-sm text-ink">{r.description}</p> : null}
                {r.switches ? <div className="max-lg:hidden">{r.switches}</div> : null}
              </div>
            ) : null}
            {/* Phone: quantity and price on one row. From 1024px they are the table's own columns. */}
            <div className="col-span-full flex flex-wrap items-center gap-x-2 gap-y-1 lg:contents">
              <div className="min-w-0 lg:col-start-2 lg:row-start-1">
                {r.qty ? (
                  <div className="flex items-center gap-1">
                    {r.qty.onLess ? <button type="button" aria-label={`Less ${r.name}`} onClick={r.qty.onLess} className={STEP}>−</button> : null}
                    <div className={cn(BOXED, 'min-w-0 lg:w-full')}>
                      <NumberBox fit min={r.qty.min} aria-label={`Quantity of ${r.name}`} value={r.qty.value} onValue={r.qty.onChange} onBlur={r.qty.onBlur} className="border-0 bg-transparent px-1.5 focus-visible:ring-0 lg:!w-auto lg:min-w-0 lg:flex-1" />
                      <span data-testid="qty-unit" className="max-w-[4.5rem] break-words pr-2 text-ui-sm leading-4 text-ink">{r.unit}</span>
                    </div>
                    {r.qty.onMore ? <button type="button" aria-label={`More ${r.name}`} onClick={r.qty.onMore} className={STEP}>+</button> : null}
                  </div>
                ) : r.qtyText ? <span className="flex min-h-tap items-center text-ui-sm text-ink lg:justify-end lg:text-right">{r.qtyText}</span> : null}
              </div>
              <div className={cn('ml-auto min-w-0 lg:col-start-3 lg:row-start-1 lg:ml-0', r.zero === 'Included' && 'hidden')}>
                {r.rateBox ? (
                  <div className="flex items-center gap-1">
                    <span aria-hidden="true" className="text-ui-sm text-ink lg:hidden">at</span>
                    <div className={cn(BOXED, 'w-24 lg:w-full')}>
                      <span aria-hidden="true" className="pl-2 text-ui-sm text-ink">$</span>
                      <NumberBox data-rate aria-label={`Rate of ${r.name}`} value={r.rateBox.value} onValue={r.rateBox.onChange} onBlur={r.rateBox.onBlur} className="min-w-0 flex-1 border-0 bg-transparent px-1.5 focus-visible:ring-0" />
                    </div>
                  </div>
                ) : (
                  <span className={VALUE}>{r.unit === 'percent' || !r.qty ? null : <span className="text-ui-sm lg:hidden">at</span>}{r.rate}</span>
                )}
              </div>
            </div>
            {r.switches ? (
              <button type="button" aria-expanded={openId === r.id} aria-label={`Options for ${r.name}`} onClick={() => setOpenId((o) => (o === r.id ? null : r.id))} className="col-span-full flex min-h-tap items-center gap-1 justify-self-start text-left text-ui-sm font-semibold text-ink lg:hidden">
                Options{r.differs?.length ? ` · ${r.differs.join(', ')}` : ''}<ChevronDown aria-hidden="true" className={cn('h-4 w-4 shrink-0', openId === r.id && 'rotate-180')} />
              </button>
            ) : null}
            {r.switches && openId === r.id ? <div className="col-span-full lg:hidden">{r.switches}</div> : null}
            {r.note ? <div className="col-span-full flex flex-col lg:row-start-3">{r.note}</div> : null}
          </li>
        ))}
      </ul>
      {total || movable ? (
        <div data-testid="lines-total" className={cn('flex flex-wrap items-center justify-between gap-x-3 border-t-2 border-surface-line py-1 font-semibold text-ink lg:grid lg:gap-x-2', columns)}>
          {total ? <span className="py-1.5 lg:col-span-2 lg:col-start-2 lg:row-start-1 lg:text-right">{total.label}</span> : null}
          {total ? <span className="ml-auto whitespace-nowrap text-right text-ui-lg tabular-nums lg:col-start-4 lg:row-start-1">{total.value}</span> : null}
          {/* Under the total on a phone, at its left on a computer: no row of its own above the list. */}
          {movable ? <button type="button" aria-pressed={reorder} onClick={() => setReordering(!reorder)} className="min-h-tap w-full rounded-ui text-left text-ui-sm font-semibold text-ink underline underline-offset-2 lg:col-start-1 lg:row-start-1 lg:w-auto lg:justify-self-start">{reorder ? 'Done reordering' : 'Reorder'}</button> : null}
        </div>
      ) : null}
    </div>
  )
}
