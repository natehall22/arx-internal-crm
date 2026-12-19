'use client'

import { useEffect, useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { BottomBar } from '@/components/ui/bottom-bar'
import { Card } from '@/components/ui/card'
import { FillBar } from '@/components/ui/fill-bar'
import { MarginDial, type DialTone } from '@/components/ui/goal-ring'
import { useCountTo } from '@/components/ui/count-to'
import { cn } from '@/lib/cn'
import { formatCents } from '@/lib/format'
import { computeQuoteMargin, formatMarginBp, linesCostCents, quoteSectionDials, type CostedItem, type MarginLine, type MarginStatus, type SectionDial } from '@/lib/quote-margin'
import { LOOK_CLASS, type UiTone } from '@/lib/company-look'

/**
 * Staff-only margin bar on the proposal builder (lib/quote-margin.ts). Rendered only when the builder route sent `quoteMargin`
 * (company switch on AND the viewer may see price-book costs). Never stored, never on the customer's quote or PDF.
 *
 * A slim bar fixed at the bottom (above the phone tab bar): Quote · Cost · Profit · Margin, the state and the goal line. Tap it
 * to open the full panel: break-even, "charge $X to reach your goal", this quote's overhead, and one speedometer per
 * price-list section (Plants, Sod, Site work, …). The dials live in the panel, not the bar, so the bar stays slim on a phone.
 * Numbers count to their new value when lines change
 * (the shared motion kit: no memory key, so the numbers count from 0 on open, from the shown value on a change, and nothing is remembered on the device; reduced
 * motion = no count).
 *
 * Cost = price-book cost x quantity for every counted line (kits: the sum of their parts) + overhead. Overhead starts at the company
 * default and can be changed for this quote while building (a what-if: not saved; the stored quote has no cost fields).
 */
export const MARGIN_STATE_WORDS: Record<MarginStatus, string> = {
  empty: 'No lines yet',
  below_cost: 'Below break-even',
  below_target: 'Below target',
  target_met: 'Target met',
}

const STATE_TONE: Record<MarginStatus, 'neutral' | 'danger' | 'warning' | 'success'> = {
  empty: 'neutral',
  below_cost: 'danger',
  below_target: 'warning',
  target_met: 'success',
}

function Money({ cents, testId }: { cents: number; testId: string }) {
  const shown = useCountTo(cents)
  return <span className="whitespace-nowrap font-semibold tabular-nums" data-testid={testId}>{formatCents(shown === null ? cents : Math.round(shown))}</span>
}

/** A section dial's color: gray when its cost is not fully known (never a "goal met" color on a guess). */
function dialTone(d: SectionDial): DialTone {
  if (d.cost !== 'all') return 'neutral'
  if (d.status === 'below_cost') return 'danger'
  if (d.status === 'below_target') return 'amber'
  return 'good'
}

export default function QuoteMarginPanel({
  lines,
  itemsById,
  saleCents,
  targetPercent,
  overheadCents,
  sectionLabel,
  tone = 'plain',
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
}) {
  const [open, setOpen] = useState(false)
  const [overheadRaw, setOverheadRaw] = useState((overheadCents / 100).toFixed(2))
  useEffect(() => setOverheadRaw((overheadCents / 100).toFixed(2)), [overheadCents])
  const typed = Number(overheadRaw)
  const overhead = overheadRaw.trim() === '' || !Number.isFinite(typed) || typed < 0 ? 0 : Math.round(typed * 100)
  const { costCents, uncosted } = linesCostCents(lines, itemsById)
  const m = computeQuoteMargin({ saleCents, costCents: costCents + overhead, targetPercent })
  const marginShown = useCountTo(m.marginBp)
  // How far toward the goal margin this quote is (the bar fills to the goal; past it, full).
  const fill = m.marginBp === null || targetPercent <= 0 ? (m.marginBp !== null && m.marginBp > 0 ? 100 : 0) : Math.max(0, Math.min(100, (m.marginBp / (targetPercent * 100)) * 100))
  // Per-section dials, shown in the panel only. No line totals on the lines = no dials (the bar's line is the reading).
  const sections = open ? quoteSectionDials(lines, itemsById, targetPercent, sectionLabel) : []
  const hasGoal = targetPercent > 0
  const themed = tone === 'themed'

  const headline =
    m.status === 'empty' ? 'Add lines to see the margin.'
    : m.status === 'below_cost' ? `Below cost. Charge ${formatCents(m.breakEvenShortCents)} more to break even.`
    : m.status === 'below_target' ? `Below your ${targetPercent}% goal. Charge ${formatCents(m.targetShortCents)} more to reach it.`
    : hasGoal ? `Goal met (${targetPercent}%).`
    : 'Covers its cost. No margin goal is set.'
  const stateWord = m.status === 'target_met' && !hasGoal ? 'Covers cost' : MARGIN_STATE_WORDS[m.status]

  return (
    <BottomBar nav inlineAt="never" className={cn('flex-col items-stretch gap-0 px-3 pt-2 text-[#2c2c2a]', themed && LOOK_CLASS.bottomBar)}>
      <div className="w-full" data-testid="quote-margin-panel" aria-label="Margin (staff only)">
        {themed ? <div aria-hidden="true" className="mb-1.5 h-1 w-full rounded-ui bg-theme-stripe" /> : null}
        {open && (
          <Card className="mb-2 max-h-[55dvh] overflow-y-auto p-3" data-testid="quote-margin-detail">
            <p className="text-sm font-medium">Staff only · not on the customer&apos;s quote</p>
            <p className="mt-1 text-base font-semibold" data-testid="quote-margin-headline">{headline}</p>
            {m.targetPriceCents > 0 && (
              <p className="mt-1 text-base" data-testid="margin-target-price">
                {!hasGoal ? `Break-even price: ${formatCents(m.targetPriceCents)}.`
                  : m.targetShortCents > 0 ? `Charge ${formatCents(m.targetPriceCents)} to reach your ${targetPercent}% goal.`
                  : `Lowest price for your ${targetPercent}% goal: ${formatCents(m.targetPriceCents)}.`}
              </p>
            )}
            <p className="mt-1 text-sm">Cost: price book {formatCents(costCents)} + overhead {formatCents(overhead)}.</p>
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
                {uncosted === 1 ? '1 line has' : `${uncosted} lines have`} no cost in the price book, so the cost shown is low.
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
                        share={d.share}
                        tone={dialTone(d)}
                        caption={d.caption}
                        name={d.label}
                        note={d.cost === 'some_missing' ? 'Some lines have no cost' : undefined}
                        goal={hasGoal && d.cost === 'all' ? targetPercent / 100 : null}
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
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-h-[44px] w-full flex-col gap-1 rounded-ui text-left"
          data-testid="quote-margin-bar"
        >
          <span className="grid w-full grid-cols-4 gap-2 text-sm">
            <span className="flex flex-col"><span>Quote</span><Money cents={m.saleCents} testId="margin-sale" /></span>
            <span className="flex flex-col"><span>Cost</span><Money cents={m.costCents} testId="margin-cost" /></span>
            <span className="flex flex-col"><span>Profit</span><Money cents={m.profitCents} testId="margin-profit" /></span>
            <span className="flex flex-col"><span>Margin</span><span className="whitespace-nowrap font-semibold tabular-nums" data-testid="margin-percent">{formatMarginBp(marginShown === null ? m.marginBp : Math.round(marginShown))}</span></span>
          </span>
          <span className="flex w-full items-center gap-2">
            <Badge tone={STATE_TONE[m.status]} className="shrink-0" data-testid="margin-state">{stateWord}</Badge>
            <FillBar share={fill / 100} className="h-2 flex-1" barClassName={m.status === 'below_cost' ? 'bg-red-600' : m.status === 'below_target' ? 'bg-amber-500' : 'bg-emerald-600'} />
            <span className="shrink-0 text-sm font-medium">{open ? 'Hide' : 'Details'}</span>
          </span>
        </button>
      </div>
    </BottomBar>
  )
}
