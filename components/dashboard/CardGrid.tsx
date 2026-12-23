import { ChevronRight } from 'lucide-react'
import Link from 'next/link'

import ChartCard from '@/components/dashboard/ChartCard'
import { FinancialPerformance } from '@/components/today/FinancialPerformance'
import { AGING_COLORS } from '@/lib/color-code'
import GoalBar from '@/components/dashboard/GoalBar'
import GoalCard from '@/components/dashboard/GoalCard'
import MyDayList from '@/components/dashboard/MyDayList'
import TeamScoreboardCard from '@/components/dashboard/TeamScoreboardCard'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { CountTo, type CountFormat } from '@/components/ui/count-to'
import { FillBar } from '@/components/ui/fill-bar'
import { MarginDial } from '@/components/ui/goal-ring'
import { HEADED_GROUPS, formatCardValue, type CardData, type CardGroup, type LeaderboardData, type ListData, type TileData } from '@/lib/dashboard-cards'
import type { ClientOrgProfile } from '@/lib/org-profile'
import { LOOK_CLASS, type UiTone } from '@/lib/company-look'
import { emptyFor } from '@/lib/home-actions'
import { TODAY_CARD_HREF } from '@/lib/today-cards'

/**
 * The card dashboard (lib/dashboard-cards.ts): one tile per number card, one table per leaderboard, in the owner's order.
 * Presentational only — every number was read from an existing source on the server and arrives ready; a failed read is "—".
 * Text is dark on white (contrast rule); no hover-only actions; tables scroll inside their own box with the name pinned.
 * Every number counts up from 0 on every open and bars fill (components/ui/count-to.tsx); dollars too.
 * The server HTML carries the real numbers.
 */
const BAR = 'bg-green-500'

/** The counting format for a tile's display (a percent tile shows whole percents, like formatCardValue). */
const tileFormat = (d: TileData['display']): CountFormat => (d === 'money' ? 'money' : d === 'percent' ? 'percent' : 'count')

/** What a card cannot narrow by the page filters ("All divisions · This month"), in small dark text under its name. */
export function FilterNote({ note, className = '' }: { note?: string; className?: string }) {
  return note ? <p className={`text-sm font-medium text-gray-900 ${className}`} data-filter-note>{note}</p> : null
}

const nothingYet = (items: Array<{ key: string; label: string }>) => (
  <><span className="font-semibold">Nothing yet: </span>{items.map((i) => i.label).join(', ')}.</>
)

/**
 * The numbers after the four on top: rows of ONE quiet card (label left, number right), each opening the list behind it. The ones
 * with nothing in them yet are said once, in one line, never a dash and a sentence each (Nathan 2026-12-23).
 */
export function MoreNumbers({ numbers, empty }: { numbers: TileData[]; empty: Array<{ key: string; label: string }> }) {
  if (numbers.length === 0) return empty.length ? <p className="mb-4 text-ui-base text-ink sm:mb-6" data-empty-numbers>{nothingYet(empty)}</p> : null
  return (
    <Card role="region" className="mb-4 p-4 sm:mb-6 sm:p-5" aria-label="More numbers" data-more-numbers>
      <h2 className="text-ui-lg font-semibold text-ink">More numbers</h2>
      <ul className="mt-1 grid sm:grid-cols-2 sm:gap-x-8">
        {numbers.map((t) => {
          const note = [t.filterNote, t.value === null && t.unavailable ? t.unavailable : t.sub].filter(Boolean).join(' · ')
          const href = TODAY_CARD_HREF[t.key]
          const row = (
            <>
              <span className="min-w-0 flex-1">
                <span className="block text-ui-base font-medium text-ink">{t.label}</span>
                {note ? <span className="block text-ui-sm text-ink-muted">{note}</span> : null}
              </span>
              <span className="shrink-0 text-ui-lg font-semibold tabular-nums text-ink"><TileNumber t={t} /></span>
              {href ? <ChevronRight aria-hidden="true" className="h-[18px] w-[18px] shrink-0 text-ink-muted" strokeWidth={1.75} /> : null}
            </>
          )
          const cls = 'flex min-h-tap items-center gap-3 border-b border-surface-line py-3'
          return <li key={t.key} data-card={t.key}>{href ? <Link href={href} className={`${cls} hover:bg-surface-subtle`}>{row}</Link> : <div className={cls}>{row}</div>}</li>
        })}
      </ul>
      {empty.length ? <p className="pt-3 text-ui-sm text-ink" data-empty-numbers>{nothingYet(empty)}</p> : null}
    </Card>
  )
}

/** A tile's number, counting (a percent is whole, the same text formatCardValue writes). */
export function TileNumber({ t }: { t: TileData }) {
  return <CountTo value={t.value === null ? null : t.display === 'percent' ? Math.round(t.value) : t.value} format={tileFormat(t.display)} />
}

function Tile({ t, tone }: { t: TileData; tone: UiTone }) {
  const max = Math.max(0, ...(t.parts ?? []).map((p) => p.value ?? 0))
  // Nothing yet: say so instead of "$0", an empty dial and empty bars.
  const empty = emptyFor(t.key, t.value, t.previous)
  return (
    <div className={`${tone === 'themed' ? `${LOOK_CLASS.card} rounded-ui shadow-sm p-4 border` : 'bg-white rounded-xl shadow-sm p-4 border border-gray-100'} flex flex-col${t.parts ? ' sm:col-span-2' : ''}`} data-card={t.key}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-medium text-gray-800">{t.label}</p>
        {t.ownersOnly ? <Badge tone="warning" className="shrink-0">Owners only</Badge> : null}
      </div>
      <FilterNote note={t.filterNote} />
      {empty ? <p className="mt-2 text-base font-semibold text-gray-900">{empty.text}</p> : <>
      <div className="mt-1 flex items-center justify-between gap-2">
        <p className="text-2xl sm:text-3xl font-bold text-gray-900 tabular-nums"><TileNumber t={t} /></p>
        {t.dialShare !== undefined ? (
          <MarginDial
            share={t.dialShare === null ? null : Math.max(0, t.dialShare)}
            tone={t.dialShare === null ? 'neutral' : t.dialShare < 0 ? 'danger' : 'good'}
            caption={t.dialShare === null ? 'No margin yet' : `${Math.round(t.dialShare * 100)}%`}
            label="Margin:"
          />
        ) : null}
      </div>
      {t.unavailable && t.value === null ? <p className="text-sm text-gray-800 mt-1">{t.unavailable}</p> : null}
      {t.sub ? <p className="text-sm text-gray-800 mt-1">{t.sub}</p> : null}
      {t.parts ? (
        <div className="mt-3 space-y-2">
          {t.parts.map((p) => (
            <div key={p.key}>
              <div className="flex justify-between text-sm text-gray-900"><span>{p.label}</span><span className="font-semibold tabular-nums"><CountTo value={p.value} format={tileFormat(p.display)} /></span></div>
              <FillBar share={max > 0 && p.value !== null ? p.value / max : 0} barClassName={p.key === 'cost' ? 'bg-amber-700' : 'bg-brand-700'} className="mt-1" />
            </div>
          ))}
        </div>
      ) : null}
      {t.history ? <MarginHistory months={t.history} target={t.target ?? null} /> : null}
      {t.goal !== null && t.value !== null ? (
        <div className="mt-3">
          <GoalBar label="Goal" current={t.value} goal={t.goal} color={BAR} format={(n) => formatCardValue(t.display, n)} />
        </div>
      ) : null}
      </>}
    </div>
  )
}

function ListCard({ list, tone }: { list: ListData; tone: UiTone }) {
  if (list.key === 'my-day') return <MyDayList list={list} />
  return (
    <section className={`${tone === 'themed' ? `${LOOK_CLASS.card} rounded-ui shadow-sm border` : 'bg-white rounded-xl shadow-sm border border-gray-100'} overflow-hidden sm:col-span-2`} data-card={list.key}>
      <h2 className={`px-4 pt-4 pb-1 text-base sm:text-lg font-semibold ${tone === 'themed' ? LOOK_CLASS.heading : 'text-gray-900'}`}>
        {list.label}
        {list.count > 0 ? <span className="ml-2 text-sm font-semibold text-gray-800">(<CountTo value={list.count} />)</span> : null}
      </h2>
      {list.sub ? <p className="px-4 pb-2 text-sm text-gray-800">{list.sub}</p> : null}
      <FilterNote note={list.filterNote} className="px-4 pb-2" />
      {list.failed ? (
        <p className="px-4 pb-4 text-sm text-gray-800">Couldn’t load this card.</p>
      ) : list.rows.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-gray-800">{list.empty}</p>
      ) : (
        <ul className="divide-y divide-gray-100 border-t border-gray-100">
          {list.rows.map((r) => {
            const text = (
              <>
                <span className={`block text-base font-medium ${r.tone === 'warn' && r.value === undefined ? 'text-red-800' : 'text-gray-900'}`}>{r.title}</span>
                {r.detail ? <span className="block text-sm text-gray-800">{r.detail}</span> : null}
              </>
            )
            // Needs you: the list's name with its count on the right (counting), the whole row a 44px tap target.
            const body = r.value === undefined ? text : (
              <span className="flex items-center justify-between gap-3">
                <span className="min-w-0">{text}</span>
                <span className={`shrink-0 text-lg font-bold tabular-nums ${r.tone === 'warn' ? 'text-red-800' : 'text-gray-900'}`}><CountTo value={r.value} /></span>
              </span>
            )
            return (
              <li key={r.id}>
                {r.href ? <Link href={r.href} className="block min-h-[44px] px-4 py-3">{body}</Link> : <div className="px-4 py-3">{body}</div>}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** A one-number table drawn as filling bars (jobs by stage, deals by stage): label, bar, number. */
function BarList({ lb, tone }: { lb: LeaderboardData; tone: UiTone }) {
  const format = lb.columns[0]?.format === 'money' ? 'money' : 'count'
  const max = Math.max(0, ...lb.rows.map((r) => r.values[0] ?? 0))
  return (
    <Card className={`p-4 sm:col-span-2${tone === 'themed' ? ` ${LOOK_CLASS.card}` : ''}`} data-card={lb.key}>
      <h2 className={`text-base sm:text-lg font-semibold ${tone === 'themed' ? LOOK_CLASS.heading : 'text-gray-900'}`}>{lb.label}</h2>
      <FilterNote note={lb.filterNote} />
      {lb.failed ? (
        <p className="mt-1 text-sm text-gray-800">Couldn’t load this card.</p>
      ) : lb.rows.length === 0 ? (
        <p className="mt-1 text-sm text-gray-800">{lb.empty}</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {lb.rows.map((r) => (
            <li key={r.id} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3">
              <span className="text-sm font-medium text-gray-900 truncate">{r.name}</span>
              <FillBar share={max > 0 && r.values[0] !== null ? (r.values[0] ?? 0) / max : 0} />
              <span className="text-sm font-bold text-gray-900 tabular-nums text-right min-w-[2.5rem]"><CountTo value={r.values[0] ?? null} format={format} /></span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

const cellFormat = (f: LeaderboardData['columns'][number]['format']): CountFormat => f

/** Unpaid invoices by age, one color per age from on time to very late. */
const AGE_COLORS: Record<string, string> = AGING_COLORS

/** "Unpaid by age" as one stacked bar with every bucket ($0 included) and a legend row each. */
function StackedAging({ lb, tone }: { lb: LeaderboardData; tone: UiTone }) {
  const amount = lb.columns.findIndex((c) => c.format === 'money')
  const count = lb.columns.findIndex((c) => c.format === 'count')
  const total = lb.rows.reduce((t, r) => t + (r.values[amount] ?? 0), 0)
  return (
    <Card className={`p-4 sm:col-span-2${tone === 'themed' ? ` ${LOOK_CLASS.card}` : ''}`} data-card={lb.key}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className={`text-base sm:text-lg font-semibold ${tone === 'themed' ? LOOK_CLASS.heading : 'text-gray-900'}`}>{lb.label}</h2>
        <p className="text-lg font-bold tabular-nums text-gray-900"><CountTo value={total} format="money" /></p>
      </div>
      <FilterNote note={lb.filterNote} />
      <div aria-hidden="true" data-testid="aging-bar" className="home-track mt-3 flex h-4 overflow-hidden">
        {lb.rows.map((r) => <span key={r.id} style={{ width: total > 0 ? `${((r.values[amount] ?? 0) / total) * 100}%` : 0, background: AGE_COLORS[r.id] }} />)}
      </div>
      <ul className="mt-3 space-y-2">
        {lb.rows.map((r) => (
          <li key={r.id} className="flex items-center gap-2 text-sm text-gray-900">
            {/* ui-ok: a legend dot */}<span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full" style={{ background: AGE_COLORS[r.id] }} />
            <span className="min-w-0 flex-1">{r.name}{count >= 0 ? <span className="text-gray-800"> · {r.values[count] ?? 0}</span> : null}</span>
            <span className="font-semibold tabular-nums"><CountTo value={r.values[amount] ?? 0} format="money" /></span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/**
 * Profit card: the margin for each of the last months, one bar each, with the company's target as a dashed line. The axis starts
 * at 25% (lower when a month or the target is under it) so months can be told apart, and says so.
 */
function MarginHistory({ months, target }: { months: NonNullable<TileData['history']>; target: number | null }) {
  const values = months.flatMap((m) => (m.margin === null ? [] : [m.margin * 100]))
  const lowest = Math.min(...values, target ?? 100)
  const floor = lowest >= 27 ? 25 : Math.floor((lowest - 5) / 5) * 5
  const top = Math.max(floor + 5, ...values, target ?? 0)
  const px = (pct: number) => Math.max(0, ((pct - floor) / (top - floor)) * 80)
  return (
    <div className="mt-4" data-testid="margin-history">
      <p className="text-sm font-semibold text-gray-900">Margin, last 6 months</p>
      <p className="text-xs text-gray-800">{target === null ? '' : `Dashed line: ${target}% goal · `}chart starts at {floor}%</p>
      <div className="relative mt-2 h-20">
        <div aria-hidden="true" className="flex h-full items-end gap-2">
          {months.map((m) => <span key={m.label} className="home-fill-good min-w-0 flex-1" style={{ height: `${m.margin === null ? 0 : px(m.margin * 100)}px` }} />)}
        </div>
        {target === null ? null : <span aria-hidden="true" data-testid="margin-target" className="absolute inset-x-0 border-t-2 border-dashed border-gray-900" style={{ bottom: `${px(target)}px` }} />}
      </div>
      <ol className="mt-1 flex gap-2">
        {months.map((m) => (
          <li key={m.label} className="flex min-w-0 flex-1 flex-col items-center">
            <span className="text-xs font-semibold tabular-nums text-gray-900">{m.margin === null ? '—' : `${Math.round(m.margin * 100)}%`}</span>
            <span className="text-xs text-gray-800">{m.label}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function Leaderboard({ lb, tone }: { lb: LeaderboardData; tone: UiTone }) {
  if (lb.key === 'ar-aging' && !lb.failed && lb.rows.length > 0) return <StackedAging lb={lb} tone={tone} />
  if (lb.bars) return <BarList lb={lb} tone={tone} />
  return (
    <section className={`${tone === 'themed' ? `${LOOK_CLASS.card} rounded-ui shadow-sm border` : 'bg-white rounded-xl shadow-sm border border-gray-100'} overflow-hidden sm:col-span-2 lg:col-span-4`} data-card={lb.key}>
      <h2 className={`px-4 pt-4 pb-2 text-base sm:text-lg font-semibold ${tone === 'themed' ? LOOK_CLASS.heading : 'text-gray-900'}`}>{lb.label}</h2>
      <FilterNote note={lb.filterNote} className="px-4 pb-2" />
      {lb.failed ? (
        <p className="px-4 pb-4 text-sm text-gray-800">Couldn’t load this card.</p>
      ) : lb.rows.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-gray-800">{lb.empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-t border-gray-100 text-left text-gray-800">
                <th scope="col" className="sticky left-0 bg-white px-4 py-2 font-semibold">Name</th>
                {lb.columns.map((c) => (
                  <th key={c.key} scope="col" className="px-3 py-2 text-right font-semibold whitespace-nowrap">{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {lb.rows.map((r) => (
                <tr key={r.id}>
                  <th scope="row" className="sticky left-0 bg-white px-4 py-3 text-left font-medium text-gray-900">{r.name}</th>
                  {r.values.map((v, i) => (
                    <td key={lb.columns[i]?.key ?? i} className="px-3 py-3 text-right font-semibold text-gray-900 whitespace-nowrap"><CountTo value={v} format={cellFormat(lb.columns[i]?.format ?? 'count')} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

const GROUP_HEADINGS: Partial<Record<CardGroup, string>> = {
  Projects: 'Projects',
  Problems: 'Today’s problems',
  'My day': 'My day',
  Billing: 'Billing',
  'Off-season': 'Off-season: renewals and balances',
}

/** What the scoreboard card needs to draw the classic scoreboard (role dashboards only; without it the card is left out). */
export type ScoreboardContext = { role: string; orgProfile: ClientOrgProfile; canvassing: boolean; userId: string }

export default function CardGrid({ cards, scoreboard, tone = 'plain' }: { cards: CardData[]; scoreboard?: ScoreboardContext; /** The company's look (lib/company-look.ts): cream cards with a gold edge when on. Today keeps the plain cards. */ tone?: UiTone }) {
  let lastGroup: CardGroup | undefined
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
      {cards.map((c) => {
        const heading = c.group && c.group !== lastGroup && HEADED_GROUPS.includes(c.group) ? GROUP_HEADINGS[c.group] : null
        lastGroup = c.group
        // A card that shows dollars (or is owners-only) is never counted on open: the real value from the first paint.
        return (
          <div key={c.key} className="contents">
            {heading ? <h2 className={`col-span-full text-lg font-bold ${tone === 'themed' ? LOOK_CLASS.heading : 'text-gray-900'} mt-2`} data-group-heading>{heading}</h2> : null}
            {c.kind === 'leaderboard' ? <Leaderboard lb={c} tone={tone} />
              : c.kind === 'list' ? <ListCard list={c} tone={tone} />
              : c.kind === 'chart' ? <ChartCard chart={c} />
              : c.kind === 'goal' ? <GoalCard g={c} className={tone === 'themed' ? LOOK_CLASS.card : undefined} />
              : c.kind === 'scoreboard' ? (scoreboard ? <div className="sm:col-span-2 lg:col-span-4"><TeamScoreboardCard {...scoreboard} /></div> : null)
              // Financial performance (moved from Today, 2026-12-23): the same panel, whole width, loading its other periods itself.
              : c.kind === 'performance' ? <div className="sm:col-span-2 lg:col-span-4" data-card={c.key}><FinancialPerformance data={c} /></div>
              // Whole screens and classic sections are drawn by the role dashboard itself, never inside the grid; the pulse is Today-only.
              : c.kind === 'widget' || c.kind === 'classic' || c.kind === 'pulse' ? null
              : <Tile t={c} tone={tone} />}
          </div>
        )
      })}
    </div>
  )
}
