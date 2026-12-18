'use client'

import { useEffect, useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { BottomBar } from '@/components/ui/bottom-bar'
import { Card } from '@/components/ui/card'
import { MarginDial } from '@/components/ui/goal-ring'
import { useCountTo } from '@/components/ui/count-to'
import { formatCents } from '@/lib/format'
import { computeQuoteMargin, formatMarginBp, linesCostCents, marginShare, quoteSectionDials, type CostedItem, type MarginLine, type MarginStatus, type SectionDial } from '@/lib/quote-margin'

/**
 * Staff-only margin bar on the proposal builder (lib/quote-margin.ts). Rendered only when the builder route sent `quoteMargin`
 * (company switch on AND the viewer may see price-book costs). Never stored, never on the customer's quote or PDF.
 *
 * A slim bar fixed at the bottom (above the phone tab bar): Quote · Cost · Profit · Margin and the state. Where the goal
 * line was, one speedometer per price-list section (Plants, Sod, Site work, …), side by side. Tap the numbers to open the full
 * panel: break-even, "charge $X to reach your goal", and this quote's overhead. Numbers count to their new value when lines change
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

function dialTone(status: MarginStatus): 'gold' | 'amber' | 'danger' {
  if (status === 'below_cost') return 'danger'
  if (status === 'below_target') return 'amber'
  return 'gold'
}

export default function QuoteMarginPanel({
  lines,
  itemsById,
  saleCents,
  targetPercent,
  overheadCents,
  sectionLabel,
}: {
  lines: readonly MarginLine[]
  itemsById: ReadonlyMap<string, CostedItem>
  /** The one-time price after discount, before sales tax, in cents. */
  saleCents: number
  targetPercent: number
  overheadCents: number
  /** Price-list section names, same words as the Items step. */
  sectionLabel?: (raw: string) => string
}) {
  const [open, setOpen] = useState(false)
  const [overheadRaw, setOverheadRaw] = useState((overheadCents / 100).toFixed(2))
  useEffect(() => setOverheadRaw((overheadCents / 100).toFixed(2)), [overheadCents])
  const typed = Number(overheadRaw)
  const overhead = overheadRaw.trim() === '' || !Number.isFinite(typed) || typed < 0 ? 0 : Math.round(typed * 100)
  const { costCents, uncosted } = linesCostCents(lines, itemsById)
  const m = computeQuoteMargin({ saleCents, costCents: costCents + overhead, targetPercent })
  const marginShown = useCountTo(m.marginBp)
  const sections = quoteSectionDials(lines, itemsById, targetPercent, sectionLabel)
  // No section totals on the lines: one dial of the quote margin the totals already show (the old line, as a dial).
  const dials: SectionDial[] = sections.length > 0 ? sections : [{
    key: 'margin',
    label: 'Margin',
    share: marginShare(m.marginBp),
    caption: formatMarginBp(m.marginBp),
    status: m.status,
  }]

  const headline =
    m.status === 'empty' ? 'Add lines to see the margin.'
    : m.status === 'below_cost' ? `Below cost. Charge ${formatCents(m.breakEvenShortCents)} more to break even.`
    : m.status === 'below_target' ? `Below your ${targetPercent}% goal. Charge ${formatCents(m.targetShortCents)} more to reach it.`
    : `Goal met (${targetPercent}%).`

  return (
    <BottomBar nav inlineAt="never" className="flex-col items-stretch gap-0 border-[#C4A35A] bg-[linear-gradient(180deg,#FFFDF8_0%,#F7F3E8_62%,#F3E6C4_100%)] px-3 pt-2 text-[#2c2c2a]">
      <div className="w-full" data-testid="quote-margin-panel" aria-label="Margin (staff only)">
        <div aria-hidden="true" className="mb-1.5 h-1 w-full rounded-ui bg-[linear-gradient(90deg,#152238_0%,#C4A35A_55%,#E2BF73_100%)]" />
        {open && (
          <Card className="mb-2 max-h-[55dvh] overflow-y-auto p-3" data-testid="quote-margin-detail">
            <p className="text-sm font-medium">Staff only · not on the customer&apos;s quote</p>
            <p className="mt-1 text-base font-semibold" data-testid="quote-margin-headline">{headline}</p>
            {m.targetPriceCents > 0 && (
              <p className="mt-1 text-base" data-testid="margin-target-price">{m.targetShortCents > 0 ? `Charge ${formatCents(m.targetPriceCents)} to reach your ${targetPercent}% goal.` : `Lowest price for your ${targetPercent}% goal: ${formatCents(m.targetPriceCents)}.`}</p>
            )}
            <p className="mt-1 text-sm">Cost: price book {formatCents(costCents)} + overhead {formatCents(overhead)}.</p>
            {sections.length > 0 ? <p className="mt-1 text-sm">Each dial is that section’s lines. The discount and overhead stay in the totals above.</p> : null}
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
            <Badge tone={STATE_TONE[m.status]} className="shrink-0" data-testid="margin-state">{MARGIN_STATE_WORDS[m.status]}</Badge>
            <span className="min-w-0 flex-1" />
            <span className="shrink-0 text-sm font-medium">{open ? 'Hide' : 'Details'}</span>
          </span>
        </button>
        <div className="flex w-full min-w-0 gap-2 overflow-x-auto pb-1" data-testid="margin-dials">
          {dials.map((d) => (
            <span key={d.key} className="flex shrink-0 flex-col items-center rounded-ui border border-[#C4A35A] bg-[linear-gradient(180deg,#FFFDF8,#F7F3E8)] px-1 pb-1 pt-1 shadow-sm">
              <MarginDial
                share={d.share}
                tone={dialTone(d.status)}
                caption={d.caption}
                goal={targetPercent > 0 ? targetPercent / 100 : null}
                testId={`margin-dial-${d.key}`}
                label={`${d.label}, ${d.caption} margin, toward the ${targetPercent}% goal`}
              />
              <span className="max-w-[6.5rem] truncate text-sm font-medium text-[#2c2c2a]" title={d.label}>{d.label}</span>
            </span>
          ))}
        </div>
      </div>
    </BottomBar>
  )
}
