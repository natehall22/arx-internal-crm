'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronUp } from 'lucide-react'

import { BottomBar, ON_TAB_BAR } from '@/components/ui/bottom-bar'
import { Card } from '@/components/ui/card'
import { MarginDial, type DialTone } from '@/components/ui/goal-ring'
import { useCountTo } from '@/components/ui/count-to'
import { cn } from '@/lib/cn'
import { formatCents } from '@/lib/format'
import { computeQuoteMargin, formatMarginBp, linesBelowBook, linesCostCents, marginShare, NO_COST_CAPTION, quoteSectionDials, type CostedItem, type MarginLine, type MarginStatus, type SectionDial } from '@/lib/quote-margin'
import { LOOK_CLASS, type UiTone } from '@/lib/company-look'

/**
 * Staff-only margin bar on the proposal builder (lib/quote-margin.ts). Rendered only when the builder route sent `quoteMargin`
 * (company switch on AND the viewer may see price-book costs). Never stored, never on the customer's quote or PDF.
 *
 * A bar fixed at the bottom (above the phone tab bar): Quote · Cost · Profit as numbers, and Margin as a dial (the whole quote
 * against the company's goal). With 2+ price-list sections, one dial per section follows (name, margin %, the section's $), in a
 * row that scrolls (with snap) inside the bar and outside the toggle. Owner 2026-12-20: no "Target met" pill; the dial colors say
 * it. A red line shows only when something needs a look: a section (or, with one section, the quote) below the goal or below cost,
 * and lines priced below their price-book price (`linesBelowBook`). Tap the numbers to open the full panel: break-even, "charge $X
 * to reach your goal", this quote's overhead, and the same section dials at full size (one dial component, `MarginDial`).
 * Numbers count to their new value when lines change
 * (the shared motion kit: no memory key, so the numbers count from 0 on open, from the shown value on a change, and nothing is remembered on the device; reduced
 * motion = no count).
 *
 * Cost = price-book cost x quantity for every counted line (kits: the sum of their parts) + overhead. Overhead starts at the company
 * default and can be changed for this quote while building (a what-if: not saved; the stored quote has no cost fields).
 */
/** The bar's own top and bottom padding plus its border (BottomBar `pt-2` here, `pb-3`, 1px border), added to the measured content. */
const BAR_PADDING_PX = 24

function Money({ cents, testId }: { cents: number; testId: string }) {
  const shown = useCountTo(cents)
  return <span className="whitespace-nowrap text-sm font-bold tabular-nums sm:text-base" data-testid={testId}>{formatCents(shown === null ? cents : Math.round(shown))}</span>
}

/** "Near the goal" = at least this share of it (amber); further below is red. */
const NEAR_GOAL = 0.8

/** A dial's color from its status: red below the goal (or below cost), amber near it, the look's good color at/above it. */
function statusTone(status: MarginStatus, marginBp: number | null, targetPercent: number): DialTone {
  if (status === 'empty') return 'neutral'
  if (status === 'below_cost') return 'danger'
  if (status === 'below_target') return marginBp !== null && marginBp >= targetPercent * 100 * NEAR_GOAL ? 'amber' : 'danger'
  return 'good'
}

/** A section dial's color: gray when its cost is not fully known (never a "goal met" color on a guess). */
function dialTone(d: SectionDial, targetPercent: number): DialTone {
  if (d.cost !== 'all') return 'neutral'
  return statusTone(d.status, d.marginBp, targetPercent)
}

export default function QuoteMarginPanel({
  lines,
  itemsById,
  saleCents,
  targetPercent,
  overheadCents,
  sectionLabel,
  tone = 'plain',
  footer,
  staffOpen,
  onStaffOpenChange,
}: {
  lines: readonly MarginLine[]
  itemsById: ReadonlyMap<string, CostedItem>
  /** The one-time price after discount, before sales tax, in cents. */
  saleCents: number
  targetPercent: number
  overheadCents: number
  /** Price-list section names, same words as the Items step. */
  sectionLabel?: (raw: string) => string
  /** The company's look (lib/company-look.ts). Plain = the bar as before. */
  tone?: UiTone
  /** The step's own buttons: they sit inside this bar, so the screen has one bottom bar. */
  footer?: ReactNode
  /** The phone "Staff only" fold, when the page also hides costs elsewhere behind it. Left out, the panel keeps its own. */
  staffOpen?: boolean
  onStaffOpenChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  /** Phone only: the customer can see the screen, so cost, profit and margin start folded every time the builder opens. */
  const [ownStaff, setOwnStaff] = useState(false)
  const staff = staffOpen ?? ownStaff
  const setStaff = onStaffOpenChange ?? setOwnStaff
  const phoneHidden = staff ? '' : 'max-sm:hidden'
  const [overheadRaw, setOverheadRaw] = useState((overheadCents / 100).toFixed(2))
  useEffect(() => setOverheadRaw((overheadCents / 100).toFixed(2)), [overheadCents])
  const typed = Number(overheadRaw)
  const overhead = overheadRaw.trim() === '' || !Number.isFinite(typed) || typed < 0 ? 0 : Math.round(typed * 100)
  const { costCents, uncosted } = linesCostCents(lines, itemsById)
  const m = computeQuoteMargin({ saleCents, costCents: costCents + overhead, targetPercent })
  const marginShown = useCountTo(m.marginBp)
  // Nothing to judge yet: overhead alone is not a loss.
  const empty = lines.length === 0
  // Per-section dials (bar and panel). No line totals on the lines = no section dials (the Total dial is the reading).
  const sections = useMemo(() => quoteSectionDials(lines, itemsById, targetPercent, sectionLabel), [lines, itemsById, targetPercent, sectionLabel])
  const hasGoal = targetPercent > 0
  const goalShare = hasGoal ? targetPercent / 100 : null
  // The Total dial: gray (no reading) when there are no lines or no line has a cost; gray too when some lines lack a cost
  // (the margin shown is too high), never a goal-met color on a guess. Same rule as a section dial.
  const totalNoCost = m.status !== 'empty' && costCents === 0 && uncosted > 0
  // A line with no cost means the cost, and so the profit, is not known: a dash, never a number that reads as real.
  const costUnknown = uncosted > 0
  const totalTone: DialTone = empty || uncosted > 0 ? 'neutral' : statusTone(m.status, m.marginBp, targetPercent)
  const totalShare = empty || m.status === 'empty' || totalNoCost ? null : marginShare(m.marginBp)
  // The same counted value as the Margin column, so the two never disagree mid-count.
  const marginText = formatMarginBp(marginShown === null ? m.marginBp : Math.round(marginShown))
  const totalCaption = empty ? '—' : totalNoCost ? NO_COST_CAPTION : marginText
  // Some (not all) lines lack a cost: the % is too high, so the dial says so instead of showing it.
  const totalNote = !totalNoCost && m.status !== 'empty' && uncosted > 0 ? 'Some lines have no cost' : undefined
  const themed = tone === 'themed'
  // Warnings only when something needs a look: nothing when every section meets the goal (the dial colors say it).
  const belowBook = useMemo(() => linesBelowBook(lines, itemsById), [lines, itemsById])
  // ONE summary line, so the bar's height stays steady: "Sod 18.0% below 30% goal · 2 lines below book".
  const lowGoal = sections.filter((d) => d.cost === 'all' && hasGoal && d.status === 'below_target').map((d) => `${d.label} ${d.caption}`)
  const lowCost = sections.filter((d) => d.cost === 'all' && d.status === 'below_cost').map((d) => `${d.label} ${d.caption}`)
  if (lowGoal.length === 0 && lowCost.length === 0 && uncosted === 0) {
    if (m.status === 'below_cost') lowCost.push(`Margin ${formatMarginBp(m.marginBp)}`)
    else if (hasGoal && m.status === 'below_target') lowGoal.push(`Margin ${formatMarginBp(m.marginBp)}`)
  }
  const warnings: string[] = []
  // The bar's dials show "—" when a % would be too high; this line says why (the Details panel says it per section).
  if (totalNote) warnings.push(totalNote)
  // Known costs already past the sale: say so even when some lines have no cost (the real loss can only be bigger).
  if (costUnknown && m.status === 'below_cost' && lowCost.length === 0) warnings.unshift('Below cost')
  if (lowCost.length > 0) warnings.push(`${lowCost.join(', ')} below cost`)
  if (lowGoal.length > 0) warnings.push(`${lowGoal.join(', ')} below ${targetPercent}% goal`)
  if (belowBook > 0) warnings.push(belowBook === 1 ? '1 line below book' : `${belowBook} lines below book`)
  const warningText = empty ? '' : warnings.join(' · ')
  // The page keeps room for the bar's real (closed) height, so it never covers the step's buttons or leaves a gap.
  const barRef = useRef<HTMLDivElement>(null)
  const [barHeight, setBarHeight] = useState(144)
  useEffect(() => {
    const el = barRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setBarHeight(Math.ceil(el.getBoundingClientRect().height) + BAR_PADDING_PX))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const headline =
    empty || m.status === 'empty' ? 'Add lines to see the margin.'
    : totalNoCost && m.status !== 'below_cost' ? 'No line has a cost yet.'
    : costUnknown && m.status !== 'below_cost' && m.status !== 'below_target' ? 'Some lines have no cost, so the margin is not known.'
    : m.status === 'below_cost' ? `Below cost. Charge ${costUnknown ? 'at least ' : ''}${formatCents(m.breakEvenShortCents)} more to break even.`
    : m.status === 'below_target' ? `Below your ${targetPercent}% goal. Charge ${formatCents(m.targetShortCents)} more to reach it.`
    : hasGoal ? `Goal met (${targetPercent}%).`
    : 'Covers its cost. No margin goal is set.'

  return (
    <>
    <div aria-hidden="true" style={{ height: barHeight }} data-testid="margin-bar-spacer" />
    <BottomBar nav inlineAt="never" className={cn('flex-col items-stretch gap-0 px-3 pt-2 text-[#2c2c2a]', ON_TAB_BAR, themed && LOOK_CLASS.bottomBar)}>
      <div className="w-full" data-testid="quote-margin-panel" aria-label="Margin (staff only)">
        {open && (
          <Card className={cn('mb-2 max-h-[55dvh] overflow-y-auto p-3', phoneHidden)} data-testid="quote-margin-detail">
            <p className="text-sm font-medium">Staff only · not on the customer&apos;s quote</p>
            <p className="mt-1 text-base font-semibold" data-testid="quote-margin-headline">{headline}</p>
            {warningText ? <p className="mt-1 text-sm font-semibold text-[#8A1C12]" data-testid="margin-warnings-full">{warningText}</p> : null}
            {!empty && !costUnknown && m.targetPriceCents > 0 && (
              <p className="mt-1 text-base" data-testid="margin-target-price">
                {!hasGoal ? `Break-even price: ${formatCents(m.targetPriceCents)}.`
                  : m.targetShortCents > 0 ? `Charge ${formatCents(m.targetPriceCents)} to reach your ${targetPercent}% goal.`
                  : `Lowest price for your ${targetPercent}% goal: ${formatCents(m.targetPriceCents)}.`}
              </p>
            )}
            <p className={cn('mt-1 text-sm', totalNoCost && 'hidden')}>Cost: price book {formatCents(costCents)} + overhead {formatCents(overhead)}.</p>
            <label className="mt-2 block text-sm">
              Overhead for this quote ($)
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                aria-label="Overhead for this quote"
                className="mt-1 min-h-[44px] w-full rounded-ui border border-gray-300 bg-white px-3 text-base text-[#2c2c2a] sm:w-48"
                value={overheadRaw}
                onChange={(e) => setOverheadRaw(e.target.value)}
              />
            </label>
            {uncosted > 0 && (
              <p className="mt-2 text-sm" data-testid="margin-uncosted">
                {uncosted === 1 ? '1 line has' : `${uncosted} lines have`} no cost in the price book.
              </p>
            )}
            {sections.length > 0 ? (
              <section className="mt-3" aria-label="Margin by section">
                <p className="text-sm font-semibold">By section</p>
                <p className="text-sm">Each dial is that section’s lines. The discount and overhead stay in the totals above.</p>
                <div className="mt-2 flex flex-wrap gap-2" data-testid="margin-dials">
                  {sections.map((d) => (
                    <span key={d.key} className={cn('flex flex-col items-center rounded-ui border px-1 py-1 shadow-sm', themed ? LOOK_CLASS.card : 'border-gray-200 bg-white')}>
                      <MarginDial
                        size="lg"
                        share={d.share}
                        tone={dialTone(d, targetPercent)}
                        caption={d.caption}
                        name={d.label}
                        detail={formatCents(d.saleCents)}
                        note={d.cost === 'some_missing' ? 'Some lines have no cost' : undefined}
                        goal={hasGoal && d.cost === 'all' ? goalShare : null}
                        testId={`margin-dial-${d.key}`}
                        label={hasGoal ? `${d.label} margin, goal ${targetPercent}%:` : `${d.label} margin:`}
                      />
                    </span>
                  ))}
                </div>
              </section>
            ) : null}
          </Card>
        )}
        <div ref={barRef}>
        <button type="button" aria-expanded={staff} onClick={() => setStaff(!staff)} className="flex min-h-[44px] w-full items-center justify-end gap-1 text-sm font-semibold sm:hidden" data-testid="margin-staff-toggle">
          Staff only
          <ChevronUp aria-hidden="true" className={cn('h-4 w-4 transition-transform', staff && 'rotate-180')} />
        </button>
        {/* One row from sm up: figures | divider | dials (Margin first, then sections; scrolls inside) | chevron. Phones: the figures
            take the first row, the dial strip and the chevron the second. The strip is outside both toggles, so a swipe never opens
            or closes Details. */}
        <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap', phoneHidden)} data-testid="margin-staff-figures">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="min-h-[44px] basis-full rounded-ui text-left sm:basis-auto sm:shrink-0"
            data-testid="quote-margin-bar"
          >
            <span className="grid grid-cols-3 gap-x-3 text-sm sm:gap-x-5" data-testid="margin-figures">
              <span className="flex min-w-0 flex-col"><span>Quote</span><Money cents={m.saleCents} testId="margin-sale" /></span>
              <span className="flex min-w-0 flex-col"><span>Cost</span>{costUnknown ? <span className="text-sm font-bold sm:text-base" data-testid="margin-cost">—</span> : <Money cents={m.costCents} testId="margin-cost" />}</span>
              <span className="flex min-w-0 flex-col"><span>Profit</span>{empty || costUnknown ? <span className="text-sm font-bold sm:text-base" data-testid="margin-profit">—</span> : <Money cents={m.profitCents} testId="margin-profit" />}</span>
            </span>
            <span className="sr-only">{open ? 'Hide margin details' : 'Show margin details'}</span>
          </button>
          <span aria-hidden="true" className={cn('hidden h-20 w-px shrink-0 sm:block', themed ? 'bg-theme-edge' : 'bg-gray-300')} />
          <div className="-mx-1 flex min-w-0 flex-1 snap-x snap-mandatory items-start gap-4 overflow-x-auto px-1 pb-1" data-testid="margin-bar-dials">
            {/* The Margin column is this dial (the counted figure, `marginText`). */}
            <span className="snap-start">
              <MarginDial
                size="lg"
                share={totalShare}
                tone={totalTone}
                caption={totalNote ? '—' : totalCaption}
                name={sections.length > 1 ? 'Overall margin' : 'Margin'}
                goal={totalTone === 'neutral' ? null : goalShare}
                testId="bar-dial-total"
                label={hasGoal ? `Margin, goal ${targetPercent}%:` : 'Margin:'}
              />
            </span>
            {sections.length > 1 ? sections.map((d) => (
              <span key={d.key} className="snap-start pt-2">
                <MarginDial
                  size="sm"
                  share={d.share}
                  tone={dialTone(d, targetPercent)}
                  caption={d.cost === 'some_missing' ? '—' : d.caption}
                  detail={formatCents(d.saleCents)}
                  name={d.label}
                  goal={hasGoal && d.cost === 'all' ? goalShare : null}
                  testId={`bar-dial-${d.key}`}
                  label={hasGoal ? `${d.label} margin, goal ${targetPercent}%:` : `${d.label} margin:`}
                />
              </span>
            )) : null}
          </div>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-label={open ? 'Hide margin details' : 'Show margin details'}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-[#2c2c2a]"
            data-testid="quote-margin-details"
          >
            <ChevronUp aria-hidden="true" className={cn('h-5 w-5 transition-transform', open && 'rotate-180')} />
          </button>
        </div>
        {warningText ? (
          <p className={cn('mb-1 truncate text-sm font-semibold text-[#8A1C12]', phoneHidden)} title={warningText} data-testid="margin-warnings">{warningText}</p>
        ) : null}
        {footer ? <div className="border-t border-surface-line pt-2">{footer}</div> : null}
        </div>
      </div>
    </BottomBar>
    </>
  )
}
