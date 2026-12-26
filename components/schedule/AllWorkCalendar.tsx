'use client'

import * as React from 'react'
import Link from 'next/link'

import ScheduleFilterBar from '@/components/schedule/ScheduleFilterBar'
import { RangeLabel, ScheduleToolbar, useScheduleShell } from '@/components/schedule/ScheduleToolbar'
import { Button } from '@/components/ui/button'
import { formatDateWeekday } from '@/lib/format'
import type { WorkItem } from '@/lib/all-work-db'
import { addDaysYmd, weekdayOfYmd } from '@/lib/service-plans'
import { EMPTY_FILTERS, filterOptions, filterWork, tradeColor, type ScheduleFilters } from '@/lib/schedule-filters'
import { chipTitle, chipsForDay, typeBadge } from '@/lib/schedule-chips'
import { rolledLabel } from '@/lib/work-order-rolls'

type Load = { capped?: string[]; cap?: number; items: WorkItem[]; trades: Array<{ slug: string; label: string; active: boolean }>; today: string; myCrewIds: string[]; appointments: boolean; canBill?: boolean; tasks?: boolean; from: string; to: string }
type Mode = 'month' | 'week' | 'day'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const monthKey = (ymd: string) => ymd.slice(0, 7)
const mondayOf = (ymd: string) => addDaysYmd(ymd, -((weekdayOfYmd(ymd) + 6) % 7))
/** The 6-week grid (Monday first) that holds a month: the range one fetch covers, so month → week → day never refetches. */
const gridStart = (ymd: string) => mondayOf(`${monthKey(ymd)}-01`)
const monthLabel = (ymd: string) => new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${monthKey(ymd)}-15T12:00:00Z`))

export const onDay = (items: readonly WorkItem[], day: string) => items.filter((i) => i.date <= day && i.endDate >= day)

/**
 * Jobs → Schedule → All work: the owner's big picture. Month = item chips per day (colored type badge + title, 4 then "+N more"; a count per section below the large breakpoint); tap a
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
  /** A lettered trade badge: neutral with the trade's colored edge (filled tints mean a status). */
  const badge = (slug: string | null): React.CSSProperties => ({ borderColor: color(slug) })
  const shown = React.useMemo(() => filterWork(data?.items ?? [], filters), [data, filters])
  const options = React.useMemo(() => filterOptions(data?.items ?? []), [data])
  const tradeLabelOf = (slug: string) => data?.trades.find((t) => t.slug === slug)?.label ?? slug
  const day = anchor ?? data?.today ?? ''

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
  const tab = (m: Mode, label: string) => (
    <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`look-chip ${mode === m ? 'look-chip-on ' : ''}inline-flex min-h-tap grow items-center justify-center px-3 text-ui-sm font-semibold ${mode === m ? 'bg-brand-700 text-white' : ' text-ink'}`}>
      {label}
    </button>
  )

  const rangeSwitch = (
    <div role="group" aria-label="Show by" className="look-seg flex overflow-hidden rounded-ui border border-surface-line bg-surface max-sm:w-full">
      {tab('month', 'Month')}
      {tab('week', 'Week')}
      {tab('day', 'Day')}
    </div>
  )
  const title = !day ? '' : mode === 'month' ? monthLabel(day) : mode === 'week' ? <RangeLabel from={mondayOf(day)} to={addDaysYmd(mondayOf(day), 6)} /> : formatDateWeekday(day)
  const dates = { unit: mode, label: title, onPrev: () => step(-1), onNext: () => step(1), onToday: () => data && setAnchor(data.today), current: day === data?.today }
  if (!data)
    return (
      <div className="mx-auto flex max-w-[1800px] flex-col gap-3 px-4 py-3">
        <ScheduleToolbar dates={dates} range={rangeSwitch} />
        {failed ? <p className="text-ui-sm text-danger">Couldn’t load the calendar. Reload to try again.</p> : <p className="text-ui-sm text-ink">Loading…</p>}
      </div>
    )

  const item = (i: WorkItem) => (
    <Link
      key={i.key}
      href={i.href}
      className="flex min-h-tap flex-col justify-center rounded-ui border border-surface-line bg-surface px-2 py-1 text-ui-sm text-ink hover:bg-surface-subtle"
      style={{ borderLeft: `6px solid ${color(i.trade)}` }}
    >
      <span className="font-semibold">
        {i.time ? `${i.time} · ` : ''}
        {i.title}
      </span>
      <span className="text-ink">{[i.customerName, i.subtitle].filter(Boolean).join(' · ')}</span>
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
        actions={canEdit ? <Button asChild className="px-3"><Link href="/ops/schedule?view=week">+ Schedule work</Link></Button> : null}
      />
      {data.capped && data.capped.length > 0 ? (
        <p role="status" className="rounded-ui border border-surface-line bg-surface-subtle px-3 py-2 text-ui-sm font-semibold text-ink">
          {`Showing first ${data.cap ?? 2000} — narrow the dates or filters`}
        </p>
      ) : null}

      {mode === 'month' ? (
        <div className="overflow-hidden rounded-ui border border-surface-line bg-surface">
          <div className="grid grid-cols-7 border-b border-surface-line bg-surface-subtle text-center text-ui-sm font-semibold text-ink">
            {WEEKDAYS.map((w) => (
              <div key={w} className="py-1">
                {w}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {Array.from({ length: 42 }, (_, n) => addDaysYmd(start, n)).map((d) => {
              const here = onDay(shown, d)
              const bySection = new Map<string, number>()
              for (const i of here) bySection.set(i.trade ?? '', (bySection.get(i.trade ?? '') ?? 0) + 1)
              const inMonth = monthKey(d) === monthKey(day)
              const { shown: chips, more } = chipsForDay(here)
              return (
                <div key={d} className={`flex min-h-[64px] flex-col items-stretch gap-1 border-b border-r border-surface-line p-1 lg:min-h-[132px] ${inMonth ? 'bg-surface' : 'bg-surface-subtle'} ${d === data.today ? 'ring-2 ring-inset ring-brand-600' : ''}`}>
                  <button type="button" onClick={() => openDay(d)} aria-label={`${formatDateWeekday(d)}: ${here.length} item${here.length === 1 ? '' : 's'}`} className="flex min-h-[44px] flex-col items-start gap-1 text-left lg:min-h-0">
                    <span className="text-ui-sm font-semibold text-ink">{Number(d.slice(8))}</span>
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
                      <Link key={i.key} href={i.href} title={`${chipTitle(i)}${i.rolls > 0 ? ` (${rolledLabel(i.rolls)})` : ''}`} className="flex items-center gap-1 rounded-ui bg-surface-subtle px-0.5 text-ui-sm leading-5 text-ink hover:bg-surface-line">
                        <span aria-hidden="true" className="inline-flex h-5 min-w-[1.75rem] shrink-0 items-center justify-center rounded-ui border-2 bg-white px-0.5 text-ui-sm font-bold text-ink" style={badge(i.trade)}>
                          {typeBadge(i.trade ? tradeLabelOf(i.trade) : i.kind === 'appointment' ? 'Appointment' : i.kind === 'task' ? 'Task' : i.title)}
                        </span>
                        <span className="truncate">{chipTitle(i)}</span>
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
        <div className="grid gap-2 lg:grid-cols-7">
          {Array.from({ length: 7 }, (_, n) => addDaysYmd(week, n)).map((d) => {
            const list = onDay(shown, d)
            return (
              // Phone: the day-by-day list; an empty day is one line.
              <section key={d} className={`flex gap-1 rounded-ui border bg-surface px-2 ${d === data.today ? 'border-brand-600' : 'border-surface-line'} ${list.length ? 'flex-col py-2' : 'items-center justify-between lg:flex-col lg:items-stretch lg:justify-start lg:py-2'}`}>
                <button type="button" onClick={() => openDay(d)} className={`min-h-tap text-left text-ui-sm font-bold ${d === data.today ? 'text-brand-800' : 'text-ink'}`}>
                  {formatDateWeekday(d)}
                  {d === data.today ? ' · Today' : ''}
                </button>
                {list.length === 0 ? <p className="text-ui-sm text-ink">Nothing</p> : list.map(item)}
              </section>
            )
          })}
        </div>
      ) : null}

      {mode === 'day' ? <DayList items={onDay(shown, day)} render={item} /> : null}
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
