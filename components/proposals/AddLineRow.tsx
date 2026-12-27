'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/field'
import { LINE_COLUMNS, NUMBER_BOX } from '@/components/proposals/QuoteLines'
import { cn } from '@/lib/cn'
import { formatMoney } from '@/lib/format'

export type AddLineItem = { id: string; name: string; unit: string; unit_price: number }
export type TypedLine = { name: string; qty: string; unit: string; price: string }

const BLANK: TypedLine = { name: '', qty: '1', unit: 'each', price: '' }

/**
 * The table's last row: type a name, Tab to the amount, Enter, and the cursor is back on the name for the next line. A name picked from the
 * price list goes on as THAT item (`onPick`, the builder's own add); any other name, or a price or unit typed over, is a typed line (`onType`).
 * `typed` off = price-list items only (roofing add-ons).
 */
export default function AddLineRow<T extends AddLineItem>({ items, typed = true, unitLabel, autoQty, onPick, onType, children }: {
  items: readonly T[]
  typed?: boolean
  unitLabel: (unit: string) => string
  /** Items whose amount the builder works out itself (per square): the box says Auto until someone types. */
  autoQty: (item: T) => boolean
  /** `qty` null = Auto. */
  onPick: (item: T, qty: number | null) => void
  onType: (line: TypedLine) => void
  /** Beside the hint (the Taxable tick for a typed line). */
  children?: ReactNode
}) {
  const [line, setLine] = useState<TypedLine>(BLANK)
  const [touched, setTouched] = useState({ qty: false, rate: false })
  const nameRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const match = touched.rate ? undefined : items.find((i) => i.name.trim().toLowerCase() === line.name.trim().toLowerCase())
  // Someone at a keyboard can start typing at once. A phone keeps its keyboard down until the box is tapped.
  useEffect(() => { if (window.matchMedia?.('(pointer: fine)').matches) nameRef.current?.focus({ preventScroll: true }) }, [])

  const unit = match ? unitLabel(match.unit) : line.unit
  const auto = !!match && !touched.qty && autoQty(match)
  const price = match ? String(match.unit_price ?? '') : line.price
  const ready = match ? auto || Number(line.qty) > 0 : typed && !!line.name.trim() && Number(line.qty) > 0 && line.price !== '' && Number(line.price) >= 0
  const over = (patch: Partial<TypedLine>) => { setLine((l) => ({ ...l, unit, price, ...patch })); setTouched((t) => ({ ...t, rate: true })) }
  const add = () => {
    if (!ready) return
    if (match) onPick(match, auto ? null : Number(line.qty))
    else onType(line)
    setLine({ ...BLANK, unit: match ? BLANK.unit : line.unit })
    setTouched({ qty: false, rate: false })
    nameRef.current?.focus()
  }
  const label = 'sm:[&>label]:sr-only'
  return (
    <form data-testid="typed-line" onSubmit={(e) => { e.preventDefault(); add() }} className="border-t border-surface-line pt-2.5">
      <div className={cn('grid grid-cols-3 items-end gap-2', LINE_COLUMNS)}>
        <Field label="Add a line" className={cn('col-span-3 sm:col-span-1', label)}>
          {(f) => <Input ref={nameRef} {...f} list={listId} autoComplete="off" aria-label="Line name" placeholder={typed ? 'Type a name or pick an item' : 'Type an item from the price list'} value={line.name} onChange={(e) => { const name = e.target.value; setLine((l) => ({ ...l, name })); if (!name) setTouched({ qty: false, rate: false }) }} />}
        </Field>
        <datalist id={listId}>{items.map((i) => <option key={i.id} value={i.name}>{`${formatMoney(i.unit_price || 0)} · ${unitLabel(i.unit)}`}</option>)}</datalist>
        <Field label="Qty" className={label}>
          {(f) => <Input {...f} type="number" inputMode="decimal" min="0" step="any" aria-label="Line quantity" className={NUMBER_BOX} placeholder={auto ? 'Auto' : undefined} value={auto ? '' : line.qty} onFocus={(e) => e.target.select()} onChange={(e) => { const qty = e.target.value; setLine((l) => ({ ...l, qty })); setTouched((t) => ({ ...t, qty: true })) }} />}
        </Field>
        <Field label="Unit" className={label}>
          {(f) => <Input {...f} aria-label="Line unit" className="px-1.5" readOnly={!typed} value={unit} onChange={(e) => over({ unit: e.target.value })} />}
        </Field>
        <Field label="Rate" className={label}>
          {(f) => <Input {...f} type="number" inputMode="decimal" min="0" step="0.01" aria-label="Line price" placeholder="0.00" className={NUMBER_BOX} readOnly={!typed} value={price} onChange={(e) => over({ price: e.target.value })} />}
        </Field>
        <Button type="submit" variant="secondary" disabled={!ready} aria-label="Add line" className="col-span-3 w-full sm:col-span-2">Add line</Button>
      </div>
      <div className="mt-1 flex min-h-tap flex-wrap items-center gap-x-4 sm:min-h-8">
        {children}
        {line.name.trim() && !ready ? <p className="text-ui-sm text-ink" data-testid="typed-line-hint">{typed ? 'Enter a name, quantity and price' : 'Pick an item from the price list'}</p> : <p className="text-ui-sm text-ink-muted max-sm:hidden">Press Enter to add it and start the next one.</p>}
      </div>
    </form>
  )
}
