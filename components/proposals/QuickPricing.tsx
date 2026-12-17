'use client'

import { useMemo, useState } from 'react'

import GoalRing from '@/components/ui/goal-ring'
import { useCountTo } from '@/components/ui/count-to'
import { formatCents } from '@/lib/format'
import { readPriceOptions, unitAllowsFraction } from '@/lib/price-list'
import { computeQuoteMargin, formatMarginBp, itemUnitCostCents, linesCostCents, type CostedItem, type MarginLine } from '@/lib/quote-margin'

/**
 * Quick pricing: the proposal builder's Items step for companies that price a lot of small jobs fast (company switch
 * `quoteMargin.quickPricing`; lib/quote-margin.ts). Built from our own pieces (cards, GoalRing, CountTo, the builder's line functions),
 * NOT a second calculator: every tap adds or changes an ordinary quote line through the builder's own functions (`onSetQty` →
 * addLineItem / updateLineItem / removeLineItem), and every number comes from the builder's totals and the one margin function.
 * The original company and every company without the switch never render this.
 *
 * What it gives: service chips (one per price-list category, combinable), summary tiles (Quote; Cost and Profit with the margin ring
 * only for people who may see costs), one-tap packages and kits, rows with Bill each / Our cost each / Qty, the break-even line and
 * "charge $X to reach your goal", Collapse / Expand all, and Fix for what is missing before the quote can be saved.
 */
export type CalcItem = CostedItem & {
  name: string
  unit: string
  unit_price: number
  category: string
  adder_category?: string | null
  price_options?: unknown
  coverage_sqft?: number | string | null
  description?: string | null
}

export type CalcLine = MarginLine & { id: string; pricebook_item_id?: string | null; price_option_key?: string | null; quantity: number }

export type CalcProblem = { key: string; label: string; onFix: () => void }

const PRESET_UNITS = new Set(['package', 'kit'])

function sectionOf(item: CalcItem, label: (raw: string) => string): string {
  return label(item.adder_category || item.category || 'Other')
}

function Tile({ title, children, testId }: { title: string; children: React.ReactNode; testId: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-gray-200 bg-white p-3 text-[#2c2c2a] sm:p-4" data-testid={testId}>
      <p className="text-sm font-semibold uppercase tracking-wider">{title}</p>
      {children}
    </div>
  )
}

function CountMoney({ cents, testId }: { cents: number; testId: string }) {
  const shown = useCountTo(cents)
  return <p className="mt-1 whitespace-nowrap text-base font-bold tabular-nums sm:text-2xl" data-testid={testId}>{formatCents(shown === null ? cents : Math.round(shown))}</p>
}

export default function QuickPricing({
  items,
  lines,
  categoryLabel,
  saleCents,
  margin,
  problems,
  onSetQty,
  onChooseSize,
}: {
  items: readonly CalcItem[]
  lines: readonly CalcLine[]
  categoryLabel: (raw: string) => string
  /** One-time price after discount, before tax (the builder's totals), in cents. */
  saleCents: number
  /** Goal and overhead, only for people who may see costs (null = the Quote tile only, no cost column). */
  margin: { targetPercent: number; overheadCents: number } | null
  problems: readonly CalcProblem[]
  /** Set the quantity of an item's plain line (0 removes it). */
  onSetQty: (item: CalcItem, qty: number) => void
  /** Items with size options or sq ft coverage open the builder's quantity box. */
  onChooseSize: (item: CalcItem) => void
}) {
  const itemsById = useMemo(() => new Map(items.map((i) => [i.id, i] as const)), [items])
  const sections = useMemo(() => {
    const m = new Map<string, CalcItem[]>()
    for (const i of items) {
      const k = sectionOf(i, categoryLabel)
      m.set(k, [...(m.get(k) ?? []), i])
    }
    return Array.from(m.entries())
  }, [items, categoryLabel])
  const qtyOf = (itemId: string) => lines.filter((l) => l.pricebook_item_id === itemId).reduce((s, l) => s + (Number(l.quantity) || 0), 0)
  const sectionHasLines = (list: CalcItem[]) => list.some((i) => qtyOf(i.id) > 0)

  const [included, setIncluded] = useState<Set<string>>(() => {
    const on = new Set(sections.filter(([, list]) => sectionHasLines(list)).map(([k]) => k))
    if (on.size === 0 && sections[0]) on.add(sections[0][0])
    return on
  })
  const [open, setOpen] = useState<Set<string>>(() => new Set(sections.map(([k]) => k)))
  const [draft, setDraft] = useState<Record<string, string>>({})

  const { costCents, uncosted } = linesCostCents(lines, itemsById)
  const m = margin ? computeQuoteMargin({ saleCents, costCents: costCents + margin.overheadCents, targetPercent: margin.targetPercent }) : null
  const costShare = m && m.saleCents > 0 ? Math.max(0, Math.min(100, (m.costCents / m.saleCents) * 100)) : 0

  return (
    <div className="mb-6 flex flex-col gap-4 text-[#2c2c2a]" data-testid="quick-pricing">
      {/* Include in quote */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-white p-3" data-testid="calc-services">
        <span className="text-base font-semibold">Services on this quote</span>
        {sections.map(([k, list]) => {
          const on = included.has(k)
          const locked = on && sectionHasLines(list)
          return (
            <button
              key={k}
              type="button"
              aria-pressed={on}
              disabled={locked}
              title={locked ? 'Remove its lines to take it off' : undefined}
              onClick={() => setIncluded((prev) => { const n = new Set(prev); if (n.has(k)) n.delete(k); else { n.add(k); setOpen((o) => new Set(o).add(k)) } return n })}
              className={`min-h-[44px] rounded-lg border px-4 text-base font-semibold ${on ? 'border-brand-700 bg-brand-50 text-[#2c2c2a]' : 'border-gray-300 bg-white text-[#2c2c2a]'} disabled:bg-brand-50 disabled:text-[#2c2c2a]`}
            >
              {on ? '✓ ' : '+ '}{k}
            </button>
          )
        })}
      </div>

      {/* Summary tiles */}
      <div className={`grid gap-2 sm:gap-3 ${m ? 'grid-cols-3' : 'grid-cols-1'}`}>
        <Tile title="Quote" testId="calc-tile-quote"><CountMoney cents={saleCents} testId="calc-quote" /></Tile>
        {m && (
          <>
            <Tile title="Cost" testId="calc-tile-cost">
              <CountMoney cents={m.costCents} testId="calc-cost" />
              <span className="mt-2 block h-2 overflow-hidden rounded-full bg-gray-200" aria-hidden="true"><span className="block h-full rounded-full bg-brand-700 motion-safe:transition-[width] motion-safe:duration-500" style={{ width: `${costShare}%` }} /></span>
              <p className="mt-1 hidden text-sm sm:block">{m.saleCents > 0 ? `${costShare.toFixed(2)}% of quote` : 'No quote yet'}</p>
            </Tile>
            <Tile title="Profit" testId="calc-tile-profit">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <CountMoney cents={m.profitCents} testId="calc-profit" />
                  <p className="text-sm" data-testid="calc-margin">{formatMarginBp(m.marginBp)} margin</p>
                </div>
                <span className="hidden sm:block"><GoalRing share={m.marginBp === null ? null : Math.max(0, m.marginBp / 10000)} label={`${formatMarginBp(m.marginBp)} margin`} size={84} /></span>
              </div>
            </Tile>
          </>
        )}
      </div>

      {/* Break-even box */}
      {m && m.status !== 'empty' && (
        <div className={`rounded-xl border-l-4 p-3 text-base font-semibold ${m.status === 'below_cost' ? 'border-red-600 bg-red-50' : m.status === 'below_target' ? 'border-amber-500 bg-amber-50' : 'border-emerald-600 bg-emerald-50'}`} data-testid="calc-break-even">
          {m.status === 'below_cost'
            ? <p>Below cost. Charge {formatCents(m.breakEvenShortCents)} more to break even.</p>
            : <p>Break-even · {formatCents(m.costCents)}. {formatCents(m.saleCents - m.costCents)} above cost.</p>}
          {m.targetShortCents > 0 && <p className="mt-1 font-normal">Charge {formatCents(m.targetPriceCents)} to reach your goal ({margin?.targetPercent}%), {formatCents(m.targetShortCents)} more.</p>}
          {uncosted > 0 && <p className="mt-1 text-sm font-normal">{uncosted === 1 ? '1 line has' : `${uncosted} lines have`} no cost in the price book. Provisional until it is entered.</p>}
        </div>
      )}

      {/* Fix */}
      {problems.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3" data-testid="calc-fix">
          <p className="text-base font-semibold">Before you save</p>
          <ul className="mt-1 flex flex-col gap-1">
            {problems.map((p) => (
              <li key={p.key} className="flex items-center justify-between gap-2 text-base">
                <span>{p.label}</span>
                <button type="button" className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-4 text-base font-semibold" onClick={p.onFix}>Fix</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex justify-end gap-4">
        <button type="button" className="min-h-[44px] text-base font-semibold underline" onClick={() => setOpen(new Set())}>Collapse sections</button>
        <button type="button" className="min-h-[44px] text-base font-semibold underline" onClick={() => setOpen(new Set(sections.map(([k]) => k)))}>Expand sections</button>
      </div>

      {sections.filter(([k]) => included.has(k)).map(([k, list]) => {
        const isOpen = open.has(k)
        const presets = list.filter((i) => PRESET_UNITS.has(i.unit))
        const rows = list.filter((i) => !PRESET_UNITS.has(i.unit))
        return (
          <section key={k} className="rounded-xl border border-gray-200 bg-white" data-testid={`calc-section-${k}`}>
            <button type="button" aria-expanded={isOpen} className="flex min-h-[44px] w-full items-center justify-between px-4 py-3 text-left text-lg font-semibold" onClick={() => setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n })}>
              <span>{k}</span><span aria-hidden="true">{isOpen ? '▲' : '▼'}</span>
            </button>
            {isOpen && (
              <div className="border-t border-gray-200 p-4">
                {presets.length > 0 && (
                  <div className="mb-4 flex flex-wrap gap-2" data-testid="calc-presets">
                    {presets.map((p) => {
                      const q = qtyOf(p.id)
                      return (
                        <button key={p.id} type="button" className={`min-h-[44px] rounded-lg border px-4 text-base font-semibold ${q > 0 ? 'border-brand-700 bg-brand-50' : 'border-gray-300 bg-white'}`} onClick={() => onSetQty(p, q + 1)}>
                          {p.name} · {formatCents(Math.round(p.unit_price * 100))}{q > 0 ? ` · ${q} on quote` : ''}
                        </button>
                      )
                    })}
                  </div>
                )}
                {rows.length > 0 && (
                  <div className="flex flex-col divide-y divide-gray-200">
                    <div className="hidden grid-cols-[1fr_7rem_7rem_7rem] gap-2 pb-2 text-sm font-semibold sm:grid">
                      <span>Item</span><span className="text-right">Bill each</span><span className="text-right">{margin ? 'Our cost each' : ''}</span><span className="text-right">Qty</span>
                    </div>
                    {rows.map((i) => {
                      const q = qtyOf(i.id)
                      const multi = lines.filter((l) => l.pricebook_item_id === i.id).length > 1 || lines.some((l) => l.pricebook_item_id === i.id && l.price_option_key)
                      const needsBox = readPriceOptions(i.price_options).length > 0 || (Number(i.coverage_sqft) > 0 && q === 0)
                      const cost = margin ? itemUnitCostCents(i, itemsById) : null
                      const raw = draft[i.id] ?? (q > 0 ? String(q) : '')
                      return (
                        <div key={i.id} className="grid grid-cols-2 items-center gap-2 py-2 sm:grid-cols-[1fr_7rem_7rem_7rem]" data-testid="calc-row">
                          <span className="col-span-2 text-base font-medium sm:col-span-1">{i.name}{i.unit ? <span className="text-sm font-normal"> · per {i.unit}</span> : null}</span>
                          <span className="text-base sm:text-right"><span className="sm:hidden">Bill each </span>{formatCents(Math.round(i.unit_price * 100))}</span>
                          <span className="text-base sm:text-right">{margin ? <><span className="sm:hidden">Our cost </span>{cost === null ? 'Enter cost' : formatCents(cost)}</> : null}</span>
                          <span className="col-span-2 sm:col-span-1 sm:text-right">
                            {needsBox || multi ? (
                              <button type="button" className="min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-3 text-base font-semibold" onClick={() => onChooseSize(i)}>
                                {multi ? `${q} · add more` : Number(i.coverage_sqft) > 0 ? 'Sq ft or qty' : 'Choose size'}
                              </button>
                            ) : (
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                aria-label={`${i.name} quantity`}
                                className="min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-3 text-right text-base text-[#2c2c2a]"
                                value={raw}
                                placeholder="0"
                                onChange={(e) => {
                                  const v = e.target.value
                                  setDraft((d) => ({ ...d, [i.id]: v }))
                                  const n = Number(v)
                                  // Live: every valid quantity updates the line (and every total) at once.
                                  if (v.trim() !== '' && Number.isFinite(n) && n > 0) {
                                    const qty = unitAllowsFraction(i.unit) ? n : Math.round(n)
                                    if (qty > 0 && qty !== q) onSetQty(i, qty)
                                  }
                                }}
                                onBlur={(e) => {
                                  setDraft((d) => { const c = { ...d }; delete c[i.id]; return c })
                                  const n = Number(e.target.value)
                                  if ((e.target.value.trim() === '' || n === 0) && q > 0) onSetQty(i, 0)
                                }}
                              />
                            )}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}
