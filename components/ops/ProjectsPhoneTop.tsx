'use client'

/**
 * The Projects page's top on a phone with category colors on (lib/company-look.ts `softColorsOn`): the open count with "Project
 * totals" and More, six slim boxes, and one line for what is missing. The computer keeps its own layout. Presentation only:
 * every number and filter comes from the page (app/ops/OpsClient.tsx), so there is one set of rules.
 */
import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { BoxSymbol } from '@/components/ui/box-symbol'
import { MEANING_TINT, type Meaning } from '@/lib/company-look'
import { cn } from '@/lib/cn'

export type PhoneBox = {
  key: string
  label: string
  meaning: Meaning
  /** A count, or dollars as cents. null = could not be read. */
  value: number | null
  money?: boolean
  selected: boolean
  onPick: () => void
}

/** A box's dollars: never cents; from $100,000 up in thousands ("$124.5K"), the whole amount staying in the box's name. */
export function boxMoney(cents: number): { short: string; full: string } {
  const dollars = Math.round(cents / 100)
  const full = `$${dollars.toLocaleString('en-US')}`
  const short = dollars >= 100_000 ? `$${(dollars / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}K` : full
  return { short, full }
}

function Box({ box }: { box: PhoneBox }) {
  const money = box.value !== null && box.money ? boxMoney(box.value) : null
  const shown = box.value === null ? '—' : money ? money.short : String(box.value)
  const calm = box.value === 0
  // Nothing stuck is not pink.
  const tint = box.meaning === 'late' && calm ? 'stone' : MEANING_TINT[box.meaning].soft
  return (
    <button
      type="button"
      data-tint={tint}
      data-box={box.key}
      aria-pressed={box.selected}
      aria-label={`${box.label}: ${box.value === null ? 'could not load' : money ? money.full : box.value}`}
      onClick={box.onPick}
      // Name and number on one line; on the narrowest phones a long pair takes a second line rather than being cut.
      className={cn('flex min-h-12 min-w-0 flex-wrap content-center items-center gap-x-1 rounded-[14px] border text-left text-sm font-medium leading-5 text-ink min-[400px]:text-[15px] shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', money ? 'px-1 min-[400px]:px-1.5' : 'px-2', box.selected && 'ring-2 ring-ink ring-offset-1')}
    >
      <BoxSymbol meaning={box.meaning} calm={calm} />
      <span className="whitespace-nowrap">{box.label}</span>
      <span className={cn('ml-auto whitespace-nowrap font-bold tabular-nums', money ? 'text-[14px] min-[360px]:text-[15px] min-[400px]:text-[16px]' : 'text-[17px] min-[360px]:text-[19px]', box.meaning === 'late' && !calm && 'text-red-800')}>{shown}</span>
    </button>
  )
}

export function ProjectsPhoneTop({
  heading,
  totalsLabel,
  totals,
  more,
  boxes,
  missing,
}: {
  heading: string
  /** "Project totals" in the company's words. */
  totalsLabel: string
  /** The money figures the page already worked out for this person; none = no button. */
  totals: Array<{ label: string; value: string }>
  /** The page's own More menu (and Exit focus while focused). */
  more: ReactNode
  boxes: PhoneBox[]
  /** What was never entered, each with its own filter; nothing = no line. */
  missing: Array<{ key: string; count: number; words: string; selected: boolean; onPick: () => void }>
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-2.5 sm:hidden" data-testid="phone-top">
      <div className="flex items-center gap-2">
        <h1 className="min-w-0 flex-1 text-[1.1875rem] font-bold leading-6 text-ink">{heading}</h1> {/* ui-ok: the count IS the heading, sharing one slim line with the two buttons (approved phone layout) */}
        {totals.length > 0 ? <Button variant="secondary" className="shrink-0 px-3" onClick={() => setOpen(true)}>{totalsLabel}</Button> : null}
        {more}
      </div>
      {boxes.length > 0 ? <div className="grid grid-cols-2 gap-1.5 min-[400px]:gap-2" data-testid="phone-boxes">{boxes.map((b) => <Box key={b.key} box={b} />)}</div> : null}
      {missing.length > 0 ? (
        <p className="flex flex-wrap items-center gap-x-1.5 text-[15px] text-ink" data-testid="phone-missing">
          {missing.map((m, i) => (
            <span key={m.key} className="flex items-center gap-x-1.5">
              {i > 0 ? <span aria-hidden="true">·</span> : null}
              <button type="button" aria-pressed={m.selected} onClick={m.onPick} className={cn('inline-flex min-h-tap items-center gap-1 rounded-ui underline underline-offset-4', m.selected && 'font-semibold')}>
                <span className="font-semibold tabular-nums">{m.count}</span> {m.words}
              </button>
            </span>
          ))}
          <ChevronRight aria-hidden="true" className="ml-auto h-5 w-5 shrink-0" strokeWidth={1.75} />
        </p>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={totalsLabel} showClose>
          <dl className="divide-y divide-surface-line">
            {totals.map((t) => (
              <div key={t.label} className="flex min-h-tap items-center justify-between gap-3 py-2 text-ui-base text-ink">
                <dt>{t.label}</dt>
                <dd className="text-ui-lg font-semibold tabular-nums">{t.value}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </div>
  )
}
