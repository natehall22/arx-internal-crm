'use client'

import { ChevronDown } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/field'
import { NUMBER_BOX, priceText } from '@/components/proposals/QuoteLines'
import { cn } from '@/lib/cn'

export type AddLineItem = { id: string; name: string; unit: string; unit_price: number; description?: string | null }
export type TypedLine = { name: string; qty: string; unit: string; price: string }

const BLANK: TypedLine = { name: '', qty: '', unit: 'each', price: '' }
const key = (s: string) => s.trim().toLowerCase()

/**
 * The table's last row: type a name, the amount, Enter, and the cursor is back on the name for the next line. The list under the name shows
 * what matches; a click, an arrow and Enter, or Tab / Enter on the only match fills it in. A picked item (or its exact name, when only one item
 * has it) goes on as THAT item (`onPick`, the builder's own add); any other name, or a rate or unit typed over, is a typed line (`onType`).
 * Two items with one name are never guessed between. `typed` off = price-list items only (roofing).
 */
export default function AddLineRow<T extends AddLineItem>({ items, typed = true, unitLabel, priceLabel, startQty, autoQty, onPick, onType, keepInView, fromList, children }: {
  items: readonly T[]
  typed?: boolean
  unitLabel: (unit: string) => string
  /** The price as the list shows it ("$85.00 per yard", "8% of total", "from $210.00"). */
  priceLabel: (item: T) => string
  /** What the amount starts at; null = the builder works it out itself (per square), and the box says Auto until someone types. */
  startQty: (item: T) => number | null
  /** The number behind Auto: a rate or unit typed over an Auto item puts it in the box, since a typed line has nothing to work it out from. */
  autoQty: (item: T) => number
  /** `qty` null = Auto. */
  onPick: (item: T, qty: number | null) => void
  onType: (line: TypedLine) => void
  /** Keeps this row clear of the fixed bar after a line is added above it. */
  keepInView?: (row: HTMLElement) => void
  /** Phones: a button beside "Add a line" that jumps to the price list. */
  fromList?: () => void
  /** Beside the hint (the Taxable tick for a typed line). */
  children?: ReactNode
}) {
  const [line, setLine] = useState<TypedLine>(BLANK)
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [touched, setTouched] = useState<{ qty: false | 'typed' | 'kept'; rate: boolean }>({ qty: false, rate: false })
  /** The list: closed, what matches the typing, or everything (the arrow button). */
  const [list, setList] = useState<'closed' | 'matches' | 'all'>('closed')
  const [active, setActive] = useState(-1)
  const [above, setAbove] = useState(false)
  const [added, setAdded] = useState(0)
  const nameRef = useRef<HTMLInputElement>(null)
  const qtyRef = useRef<HTMLInputElement>(null)
  const rowRef = useRef<HTMLFormElement>(null)
  const listId = useId()

  const named = key(line.name) ? items.filter((i) => key(i.name) === key(line.name)) : []
  const picked = pickedId ? named.find((i) => i.id === pickedId) : undefined
  const match = touched.rate ? undefined : picked ?? (named.length === 1 ? named[0] : undefined)
  /** Several items with this very name, and nobody said which. */
  const which = !touched.rate && !match && named.length > 1
  const q = key(line.name)
  const found = list === 'all' ? items : q ? [...items].filter((i) => key(i.name).includes(q)).sort((a, b) => Number(key(b.name).startsWith(q)) - Number(key(a.name).startsWith(q))) : []
  const open = list !== 'closed' && found.length > 0 && !(list === 'matches' && !!match)

  // Someone at a keyboard can start typing at once. A phone keeps its keyboard down until the box is tapped.
  useEffect(() => { if (window.matchMedia?.('(pointer: fine)').matches) nameRef.current?.focus({ preventScroll: true }) }, [])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only after a line was added
  useEffect(() => { if (added > 0 && rowRef.current) keepInView?.(rowRef.current) }, [added])

  const start = match ? startQty(match) : 1
  const auto = start === null && !touched.qty
  const qty = touched.qty ? line.qty : start === null ? '' : String(start)
  const unit = match ? unitLabel(match.unit) : line.unit
  const price = match ? String(match.unit_price ?? '') : line.price
  const ready = match ? auto || Number(qty) > 0 : typed && !which && !!line.name.trim() && Number(qty) > 0 && line.price !== '' && Number(line.price) >= 0
  /** A rate or unit typed over a matched item makes it a typed line, at the amount the box had. */
  const over = (patch: Partial<TypedLine>) => {
    const kept = match && !touched.qty ? String(start ?? Math.round(autoQty(match) * 100) / 100) : null
    setLine((l) => ({ ...l, unit, price, ...(kept === null ? {} : { qty: kept }), ...patch }))
    setTouched((t) => ({ qty: kept === null ? t.qty : 'kept', rate: true }))
  }
  const show = (what: 'matches' | 'all') => {
    const box = nameRef.current?.getBoundingClientRect()
    // Near the bottom bar the list opens upward.
    if (box) setAbove(window.innerHeight - box.bottom < 380 && box.top > 300)
    setList(what); setActive(-1)
  }
  const fill = (i: T) => {
    setLine((l) => ({ ...l, name: i.name, unit: BLANK.unit, price: '' }))
    setPickedId(i.id); setTouched((t) => ({ qty: t.qty === 'typed' && t.qty, rate: false })); setList('closed'); setActive(-1)
  }
  const add = () => {
    if (which) { show('matches'); return }
    if (!ready) return
    if (match) onPick(match, auto ? null : Number(qty))
    else onType({ ...line, qty })
    setLine({ ...BLANK, unit: match ? BLANK.unit : line.unit })
    setPickedId(null); setTouched({ qty: false, rate: false }); setList('closed'); setAdded((n) => n + 1)
    nameRef.current?.focus({ preventScroll: true })
  }
  const onNameKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) { show(q && !match ? 'matches' : 'all'); return }
      setActive((a) => (e.key === 'ArrowDown' ? Math.min(found.length - 1, a + 1) : Math.max(0, a - 1)))
      return
    }
    if (!open) return
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setList('closed'); return }
    // The highlighted one, or the only one left. Enter fills and stays; the next Enter adds the line. Tab fills and moves on.
    const one = found[active] ?? (list === 'matches' && found.length === 1 ? found[0] : undefined)
    if ((e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) && one) {
      if (e.key === 'Enter') e.preventDefault()
      fill(one)
      if (e.key === 'Enter') qtyRef.current?.focus()
    } else if (e.key === 'Tab') setList('closed')
  }
  return (
    <form ref={rowRef} data-testid="typed-line" onSubmit={(e) => { e.preventDefault(); add() }} className="border-t border-surface-line pt-2.5">
      {fromList ? <div className="mb-1.5 flex items-center justify-between gap-2 sm:hidden"><p aria-hidden="true" className="text-ui-sm font-semibold text-ink">Add a line</p><Button type="button" variant="secondary" onClick={fromList}>Pick from price list</Button></div> : null}
      {/* The name keeps at least 260px on a computer; when the card is too narrow for that, the numbers wrap under it. */}
      <div className="grid grid-cols-3 items-end gap-2 sm:flex sm:flex-wrap">
        <Field label="Add a line" className={cn('col-span-3 sm:min-w-[260px] sm:flex-1', fromList && 'max-sm:[&>label]:sr-only')}>
          {(f) => (
            <div className="relative">
              <Input
                ref={nameRef} {...f} autoComplete="off" aria-label="Line name" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
                aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
                placeholder={typed ? 'Name or item' : 'Pick an item'} className={items.length > 0 ? 'pr-11' : undefined}
                value={line.name}
                onChange={(e) => { const name = e.target.value; setLine((l) => ({ ...l, name })); setPickedId(null); if (!name) setTouched({ qty: false, rate: false }); show('matches') }}
                onKeyDown={onNameKey}
                onBlur={() => setList('closed')}
              />
              {/* mousedown keeps the cursor in the name box, so the list is never closed before the click lands. */}
              {items.length > 0 ? <button type="button" tabIndex={-1} aria-label="Show the price list" onMouseDown={(e) => e.preventDefault()} onClick={() => { if (open) setList('closed'); else { nameRef.current?.focus({ preventScroll: true }); show('all') } }} className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-ui text-ink"><ChevronDown aria-hidden="true" className="h-4 w-4" /></button> : null}
              {open ? (
                <ul id={listId} role="listbox" aria-label="Price list" onMouseDown={(e) => e.preventDefault()} className={cn('absolute left-0 z-40 max-h-[17rem] w-full min-w-[min(20rem,calc(100vw-4rem))] overflow-y-auto rounded-ui border border-surface-line bg-surface py-1 shadow-xl sm:w-[26rem]', above ? 'bottom-full mb-1' : 'top-full mt-1')}>
                  {found.slice(0, 60).map((i, n) => (
                    <li key={i.id} id={`${listId}-${n}`} role="option" aria-selected={n === active} onClick={() => { fill(i); qtyRef.current?.focus({ preventScroll: true }) }} className={cn('flex min-h-tap cursor-pointer items-center justify-between gap-3 px-3 py-1.5 text-ink hover:bg-inset', n === active && 'bg-inset')}>
                      <span className="min-w-0 break-words font-medium">{i.name}</span>
                      <span className="shrink-0 text-right text-ui-sm tabular-nums">{priceLabel(i)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </Field>
        <Field label="Qty" className="sm:w-[4.5rem]">
          {(f) => <Input ref={qtyRef} {...f} type="number" inputMode="decimal" min="0" step="any" aria-label="Line quantity" className={NUMBER_BOX} placeholder={auto ? 'Auto' : undefined} value={qty} onFocus={(e) => e.target.select()} onChange={(e) => { const v = e.target.value; setLine((l) => ({ ...l, qty: v })); setTouched((t) => ({ ...t, qty: 'typed' })) }} />}
        </Field>
        <Field label="Unit" className="sm:w-[4rem]">
          {(f) => <Input {...f} aria-label="Line unit" className="px-1.5" readOnly={!typed} value={unit} onChange={(e) => over({ unit: e.target.value })} />}
        </Field>
        <Field label={unit === 'percent' ? 'Percent' : 'Unit price'} className="sm:w-[6rem]">
          {(f) => <Input {...f} type="number" inputMode="decimal" min="0" step="0.01" aria-label="Line price" className={NUMBER_BOX} readOnly={!typed} value={match && price !== '' ? priceText(Number(price)) : price} onChange={(e) => over({ price: e.target.value })} />}
        </Field>
        <Button type="submit" variant="secondary" disabled={!ready && !which} aria-label="Add line" className="col-span-3 w-full sm:w-28">Add line</Button>
      </div>
      <div className="mt-1 flex min-h-tap flex-wrap items-center gap-x-4 sm:min-h-8">
        {children}
        {which ? <p role="status" className="text-ui-sm font-semibold text-ink" data-testid="which-item">{named.length} items have this name. Pick one from the list.</p>
          : line.name.trim() && !ready ? <p className="text-ui-sm text-ink" data-testid="typed-line-hint">{typed ? 'Enter a name, quantity and price' : 'Pick an item from the price list'}</p>
          : <p className="text-ui-sm text-ink-muted max-sm:hidden">Press Enter to add it and start the next one.</p>}
      </div>
    </form>
  )
}
