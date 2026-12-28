'use client'

import * as React from 'react'
import Link from 'next/link'

import ScheduleFilterBar from '@/components/schedule/ScheduleFilterBar'
import { MonthLabel, RangeLabel, ScheduleToolbar, usePhoneDay, useScheduleShell } from '@/components/schedule/ScheduleToolbar'
import { AccessLine, cardTimeText, LotLines } from '@/components/schedule/schedule-kit'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/field'
import { formatDateWeekday } from '@/lib/format'
import type { WorkItem } from '@/lib/all-work-db'
import { addDaysYmd, weekdayOfYmd } from '@/lib/service-plans'
import { EMPTY_FILTERS, filterOptions, filterWork, tradeColor, type ScheduleFilters } from '@/lib/schedule-filters'
import { chipTitle, chipsForDay } from '@/lib/schedule-chips'
import { rolledLabel } from '@/lib/work-order-rolls'

type Load = { capped?: string[]; cap?: number; items: WorkItem[]; trades: Array<{ slug: string; label: string; active: boolean }>; today: string; myCrewIds: string[]; appointments: boolean; canBill?: boolean; tasks?: boolean; from: string; to: string }
type Mode = 'month' | 'week' | 'day'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const monthKey = (ymd: string) => ymd.slice(0, 7)
const mondayOf = (ymd: string) => addDaysYmd(ymd, -((weekdayOfYmd(ymd) + 6) % 7))
/** The 6-week grid (Monday first) that holds a month: the range one fetch covers, so month → week → day never refetches. */
const gridStart = (ymd: string) => mondayOf(`${monthKey(ymd)}-01`)
const monthLabel = (ymd: string) => new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${monthKey(ymd)}-15T12:00:00Z`))

const STATE_WORDS: Record<string, string> = { completed: '✓ Done', skipped: 'Skipped', in_progress: 'On site' }
/** THE today mark, the same gold as Week and Month (light and dark). */
const TODAY_MARK = 'sched-num inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-brand-200 px-2 text-ui-sm font-bold text-brand-900'

export const onDay = (items: readonly WorkItem[], day: string) => items.filter((i) => i.date <= day && i.endDate >= day)

/**
 * Jobs → Schedule → All work: the owner's big picture. Month = item chips per day (colored trade edge + words, 4 then "+N more"; a count per section below the large breakpoint); tap a
 * day for that day's list grouped by crew; Week shows every item. Tap an item to open its job / visit / appointment. Read-only.
 * Data: /api/ops/all-work. Filters: the shared ScheduleFilterBar (remembered per person; saved views in table_views).
 */
export default function AllWorkCalendar() {
  const [mode, setMode] = React.useState<Mode>('month')
  const [anchor, setAnchor] = React.useState<string | null>(null)
  const [data, setData] = React.useState<Load | null>(null)
  const [failed, setFailed] = React.useState(false)
  const [filters, setFilters] = React.useState<ScheduleFilters>(EMPTY_FILTERS)
  // Phone and tablet: a month cell only holds counts, so start on the day-by-day list (the week).
  React.useEffect(() => {
    if (window.matchMedia?.('(max-width: 1023px)').matches) setMode('week')
  }, [])
  const canEdit = useScheduleShell()?.canEdit === true
  const gridKey = anchor ? monthKey(anchor) : ''
  const loadedKey = React.useRef('')

  React.useEffect(() => {
    // The first answer already covers today's month (the server's default window is that month's grid).
    if (anchor && loadedKey.current === gridKey) return
    let alive = true
    const start = anchor ? gridStart(anchor) : null
    const q = start ? `?from=${start}&to=${addDaysYmd(start, 41)}` : ''
    fetch(`/api/ops/all-work${q}`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error('load')
        return (await res.json()) as Load
      })
      .then((d) => {
        if (!alive) return
        setFailed(false)
        setData(d)
        // First load without a day: open on today's month (the server fetched the month the day sits in).
        loadedKey.current = anchor ? gridKey : monthKey(d.today)
        setAnchor((a) => a ?? d.today)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
    // Refetch only when the month on screen changes (anchor null = the very first load).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridKey])

  const trades = React.useMemo(() => (data?.trades ?? []).filter((t) => t.active), [data])
  const color = React.useCallback((slug: string | null) => tradeColor(slug, data?.trades ?? []), [data])
  /** A phone's count per section: neutral with the trade's colored edge (filled tints mean a status). */
  const badge = (slug: string | null): React.CSSProperties => ({ borderColor: color(slug) })
  const shown = React.useMemo(() => filterWork(data?.items ?? [], filters), [data, filters])
  const options = React.useMemo(() => filterOptions(data?.items ?? []), [data])
  const day = anchor ?? data?.today ?? ''
  const showDay = usePhoneDay(mode === 'week' ? data?.today : null)

  const step = (dir: 1 | -1) => {
    if (!anchor) return
    if (mode === 'month') {
      const [y, m] = anchor.split('-').map(Number)
      const d = new Date(Date.UTC(y, m - 1 + dir, 1, 12))
      setAnchor(d.toISOString().slice(0, 10))
    } else setAnchor(addDaysYmd(anchor, dir * (mode === 'week' ? 7 : 1)))
  }
  const openDay = (d: string) => {
    setAnchor(d)
    setMode('day')
  }

  // A quiet picker beside the dates (no box, no second set of Week / Month / Day buttons): the tabs switch boards, this only the range.
  const rangeSwitch = (
    <Select data-secondary aria-label="Show by" value={mode} onChange={(e) => setMode(e.target.value as Mode)} className="w-auto border-transparent bg-transparent px-1 text-ui-sm font-semibold underline-offset-4 shadow-none hover:underline">
      <option value="month">By month</option>
      <option value="week">By week</option>
      <option value="day">By day</option>
    </Select>
  )
  const title = !day ? '' : mode === 'month' ? <MonthLabel text={monthLabel(day)} /> : mode === 'week' ? <RangeLabel from={mondayOf(day)} to={addDaysYmd(mondayOf(day), 6)} /> : formatDateWeekday(day)
  const dates = { unit: mode, label: title, onPrev: () => step(-1), onNext: () => step(1), onToday: () => { if (!data) return; setAnchor(data.today); showDay(data.today) }, current: day === data?.today }
  if (!data)
    return (
      <div className="mx-auto flex max-w-[1800px] flex-col gap-3 px-4 py-3">
        <ScheduleToolbar dates={dates} range={rangeSwitch} />
        {failed ? <p className="text-ui-sm text-danger">Couldn’t load the calendar. Reload to try again.</p> : <p className="text-ui-sm text-ink">Loading…</p>}
      </div>
    )

  /** `who`: name the crew on the card (the week; a day's list is already grouped by crew). */
  const item = (i: WorkItem, who = false) => (
    <Link
      key={i.key}
      href={i.href}
      title={i.access ? `Access: ${i.access}` : undefined}
      className="flex min-h-tap flex-col justify-center rounded-ui border border-surface-line bg-surface px-2 py-1 text-ui-sm text-ink hover:bg-surface-subtle"
      style={{ borderLeft: `6px solid ${color(i.trade)}` }}
    >
      {/* Who it is for leads; then when and which crew; then the work. */}
      {i.lot ? <LotLines lot={i.lot} /> : <span className="font-bold">{i.customerName || i.title}</span>}
      {i.time || (who && i.kind !== 'task' && i.kind !== 'appointment') ? (
        <span className="font-semibold">{[i.time ? cardTimeText({ time: i.time }) : null, who && i.kind !== 'task' && i.kind !== 'appointment' ? i.crewName ?? i.techName ?? 'No crew' : null].filter(Boolean).join(' · ')}</span>
      ) : null}
      <span>{[i.customerName || i.lot ? i.title : null, i.subtitle].filter(Boolean).join(' · ')}</span>
      {i.access ? <AccessLine text={i.access} className="lg:hidden" /> : null}
      {STATE_WORDS[i.status] ? <span className="font-semibold text-ink">{STATE_WORDS[i.status]}</span> : null}
      {i.rolls > 0 ? <span className="font-semibold text-[#7c2d12]">{rolledLabel(i.rolls)}</span> : null}
    </Link>
  )

  const start = gridStart(day)
  const week = mondayOf(day)
  return (
    <div className="mx-auto flex max-w-[1800px] flex-col gap-3 px-4 py-3">
      <ScheduleToolbar
        dates={dates}
        range={rangeSwitch}
        filters={
          <ScheduleFilterBar
            value={filters}
            onChange={setFilters}
            options={options}
            trades={trades.map((t) => ({ slug: t.slug, label: t.label, color: color(t.slug), active: t.active }))}
            total={data.items.length}
            shown={shown.length}
            typeChips
            taskChip={data.tasks === true}
            statusChoices={data.canBill ? ['scheduled', 'rolled', 'done', 'ready_to_bill'] : ['scheduled', 'rolled', 'done']}
            assigneePicker
            viewsKey="sched_all"
            defaultFilters={data.myCrewIds.length ? { ...EMPTY_FILTERS, crew: data.myCrewIds.join(',') } : undefined}
          />
        }
        // All work only looks; scheduling happens on the Week board.
        actions={
          canEdit ? (
            <Button asChild className="relative px-3" data-secondary>
              <Link href="/ops/schedule?view=week">
                {/* The same words as the other views' button: "work" goes under 1400px, the verb never. */}
                <span>+ Schedule<span className="sm:max-[1399px]:sr-only"> work</span></span>
              </Link>
            </Button>
          ) : null
        }
      />
      {data.capped && data.capped.length > 0 ? (
        <p role="status" className="rounded-ui border border-surface-line bg-surface-subtle px-3 py-2 text-ui-sm font-semibold text-ink">
          {`Showing first ${data.cap ?? 2000} — narrow the dates or filters`}
        </p>
      ) : null}

      {mode === 'month' ? (
        <div className="sched-panel overflow-hidden border border-surface-line bg-surface">
          <div className="grid grid-cols-7 border-b border-surface-line text-center text-ui-sm font-semibold uppercase tracking-wider text-ink">
            {WEEKDAYS.map((w) => (
              <div key={w} className="py-2">
                {w}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {Array.from({ length: 42 }, (_, n) => addDaysYmd(start, n)).map((d, n) => {
              const here = onDay(shown, d)
              const bySection = new Map<string, number>()
              for (const i of here) bySection.set(i.trade ?? '', (bySection.get(i.trade ?? '') ?? 0) + 1)
              const inMonth = monthKey(d) === monthKey(day)
              // A week gone by with nothing on it stays short.
              const quiet = Array.from({ length: 7 }, (_, k) => addDaysYmd(start, n - (n % 7) + k)).every((x) => x < data.today && !onDay(shown, x).length)
              const { shown: chips, more } = chipsForDay(here)
              return (
                <div key={d} className={`flex min-w-0 flex-col items-stretch gap-1 border-b border-r border-surface-line p-1 ${quiet ? '' : 'min-h-[64px] lg:min-h-[120px]'} ${weekdayOfYmd(d) % 6 === 0 ? 'sched-cell-off' : ''}`}>
                  <button type="button" onClick={() => openDay(d)} aria-label={`${formatDateWeekday(d)}: ${here.length} item${here.length === 1 ? '' : 's'}`} className="flex min-h-[44px] flex-col items-start gap-1 text-left lg:min-h-0">
                    <span className={d === data.today ? TODAY_MARK : `sched-num inline-flex h-7 items-center px-1.5 text-ui-sm font-bold ${inMonth && d >= data.today ? 'text-ink' : 'text-ink-muted'}`}>{Number(d.slice(8))}</span>
                    {/* Phone: a count per section (tap the day for the list). */}
                    <span className="flex flex-wrap gap-1 lg:hidden">
                      {Array.from(bySection, ([slug, n]) => (
                        <span key={slug || 'none'} className="inline-flex min-w-[1.5rem] items-center justify-center rounded-full border-2 bg-white px-1.5 text-ui-sm font-bold text-ink" style={badge(slug || null)}>
                          {n}
                        </span>
                      ))}
                    </span>
                  </button>
                  <div className="hidden flex-col gap-0.5 lg:flex" data-month-chips>
                    {chips.map((i) => (
                      <Link key={i.key} href={i.href} title={`${i.lot ? `${i.lot.lead} · ` : ''}${chipTitle(i)}${i.rolls > 0 ? ` (${rolledLabel(i.rolls)})` : ''}${i.access ? ` · Access: ${i.access}` : ''}`} className="min-w-0 rounded-ui bg-surface-subtle px-1 text-ui-sm leading-5 text-ink hover:bg-surface-line" style={{ borderLeft: `4px solid ${color(i.trade)}` }}>
                        {/* Words, never a two-letter code: who and what, on up to two lines. */}
                        {i.lot ? (
                          <>
                            <LotLines lot={i.lot} underClass="block truncate" />
                            <span className="line-clamp-2 [overflow-wrap:break-word]">{i.title}</span>
                          </>
                        ) : (
                          <span className="line-clamp-2 [overflow-wrap:break-word]">
                            <span className="font-bold">{i.customerName || chipTitle(i)}</span>
                            {i.customerName ? ` · ${i.title}` : ''}
                          </span>
                        )}
                        {i.time || i.crewName || i.techName ? <span className="block truncate">{[i.time ? cardTimeText({ time: i.time }) : null, i.crewName ?? i.techName].filter(Boolean).join(' · ')}</span> : null}
                      </Link>
                    ))}
                    {more > 0 ? (
                      <button type="button" onClick={() => openDay(d)} className="min-h-[20px] text-left text-ui-sm font-semibold text-brand-800 underline">
                        {`+${more} more`}
                      </button>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {mode === 'week' ? (
        <div className="grid grid-cols-1 gap-2 lg:grid-cols-7">
          {Array.from({ length: 7 }, (_, n) => addDaysYmd(week, n)).map((d) => {
            const list = onDay(shown, d)
            return (
              // Phone: the day-by-day list; an empty day is one line.
              <section key={d} data-phone-day={d} className={`scroll-mt-20 flex min-w-0 gap-1 rounded-ui border bg-surface px-2 ${d === data.today ? 'border-accent' : 'border-surface-line'} ${list.length ? 'flex-col py-2' : 'items-center justify-between lg:flex-col lg:items-stretch lg:justify-start lg:py-2'}`}>
                <button type="button" onClick={() => openDay(d)} className="flex min-h-tap flex-wrap items-center gap-x-2 text-left text-ui-sm font-bold text-ink">
                  {formatDateWeekday(d)}
                  {d === data.today ? <span className={TODAY_MARK}>Today</span> : null}
                </button>
                {list.length === 0 ? <p className="text-ui-sm text-ink">Nothing</p> : list.map((i) => item(i, true))}
              </section>
            )
          })}
        </div>
      ) : null}

      {mode === 'day' && day === data.today ? <p><span className={TODAY_MARK}>Today</span></p> : null}
      {mode === 'day' ? <DayList items={onDay(shown, day)} render={(i) => item(i)} /> : null}
    </div>
  )
}

/**
 * A day's items grouped by crew (people's own appointments under "Office"; work with no crew under "No crew"). Unscheduled tasks
 * (no time) lead the day under "Tasks" (the loader sorts them first); a timed task sits at its time under its assignee.
 */
function DayList({ items, render }: { items: WorkItem[]; render: (i: WorkItem) => React.ReactNode }) {
  if (items.length === 0) return <p className="rounded-ui border border-surface-line bg-surface p-4 text-ui-sm text-ink">Nothing on this day.</p>
  const groups = new Map<string, WorkItem[]>()
  for (const i of items) {
    const g = i.kind === 'task' && !i.time ? 'Tasks' : i.crewName ?? (i.type === 'appointment' ? 'Office' : i.techName ? i.techName : 'No crew')
    groups.set(g, [...(groups.get(g) ?? []), i])
  }
  return (
    <div className="flex flex-col gap-3">
      {Array.from(groups, ([name, list]) => (
        <section key={name} className="rounded-ui border border-surface-line bg-surface p-3">
          <h3 className="mb-2 text-base font-semibold text-ink">
            {name} <span className="font-normal">({list.length})</span>
          </h3>
          <div className="flex flex-col gap-2">{list.map(render)}</div>
        </section>
      ))}
    </div>
  )
}
