'use client'

import { useEffect, useState, type ReactNode } from 'react'
import type { ColumnDef } from '@tanstack/react-table'

import { StatusPill } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataTable, hasWords, type TableApi } from '@/components/ui/data-table'
import { Select } from '@/components/ui/field'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { Segmented } from '@/components/ui/segmented'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { TradeChip as TradeDotChip } from '@/components/ui/trade-chip'
import { townOf } from '@/lib/dispatch-week'
import { formatDateWeekday, formatMoney } from '@/lib/format'
import { JOB_STATUSES } from '@/lib/job-status'
import { statusMeta } from '@/lib/status'
import { PROJECT_FILTERS, inProjectView, isProjectFilter, orderProjects, type ProjectFilter, type ProjectListRow, type ProjectOrder, type ProjectView, type TradeChip } from '@/lib/projects-list'

const FILTER_LABELS: Record<ProjectFilter, string> = { all: 'All', active: 'Active', done: 'Done', cancelled: 'Cancelled' }
const VIEW_WORDS: Record<ProjectView, string> = { all: '', active: 'active ', done: 'done ', cancelled: 'cancelled ', owed: '', stuck: '', week: '' }

/** A long trade name is cut on a small computer screen (whole on hover), so the row stays short. */
function TradeChips({ trades, all }: { trades: TradeChip[]; all: TradeChip[] }) {
  return (
    <span className="flex flex-wrap gap-1 max-sm:contents" data-testid="trade-chips">
      {trades.map((t) => (
        <TradeDotChip key={t.slug} slug={t.slug} list={all} title={t.label} className="max-w-full sm:max-w-[7rem] min-[1400px]:max-w-[8.25rem] min-[1600px]:max-w-full">
          <span className="min-w-0 sm:truncate">{t.label}</span>
        </TradeDotChip>
      ))}
    </span>
  )
}

const statusValue = (r: ProjectListRow) => r.status.replace(/ /g, '_')
const daysWords = (days: number) => (days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'}`)
const wholeDollars = (cents: number) => formatMoney(Math.round(cents / 100), { whole: true })
const sum = (rows: ProjectListRow[], of: (r: ProjectListRow) => number | null | undefined) => rows.reduce((n, r) => n + (of(r) ?? 0), 0)
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Street and town on one line: a long street is cut, never the town. The state and ZIP are on the project itself. */
function ShortAddress({ address }: { address: string }) {
  const street = address.split(',')[0].trim()
  const town = townOf(address)
  return (
    <span title={address} className="flex whitespace-nowrap text-ui-sm font-normal leading-snug text-ink-muted sm:max-w-[11.5rem] min-[1400px]:max-w-[13.5rem] min-[1600px]:max-w-[20rem] max-sm:text-ink">
      <span className="truncate">{town && town !== street ? street : address}</span>
      {town && town !== street ? <span className="shrink-0">&nbsp;· {town}</span> : null}
    </span>
  )
}

/** Open work nobody has booked. Started work without a next day says nothing. */
const wantsDate = (r: ProjectListRow) => !r.next && r.bucket === 'active' && statusValue(r) !== 'in_progress'

/** The next day and who is on it. */
function NextCell({ row }: { row: ProjectListRow }) {
  if (!row.next) return wantsDate(row) ? <span className="whitespace-nowrap text-ui-sm text-ink-muted">No date yet</span> : null
  return (
    <span className="block whitespace-nowrap">
      <span className="block leading-snug">{formatDateWeekday(row.next.date)}</span>
      <span className="block max-w-[7.25rem] truncate text-ui-sm leading-snug text-ink-muted min-[1400px]:max-w-[8.5rem] min-[1600px]:max-w-[12rem]" title={row.next.crew ?? undefined}>{row.next.passed ? <b className="font-semibold text-ink">Date passed</b> : row.next.crew ?? 'No crew yet'}</span>
    </span>
  )
}

/** The same on a phone's one line. */
function NextLine({ row }: { row: ProjectListRow }) {
  if (!row.next) return wantsDate(row) ? <>No date yet</> : null
  return <>{formatDateWeekday(row.next.date)} · {row.next.passed ? <b className="font-semibold">Date passed</b> : row.next.crew ?? 'No crew yet'}</>
}

/** The status and how long it has been that. Stuck or on hold reads heavier. */
function StatusCell({ row, className }: { row: ProjectListRow; className: string }) {
  return (
    <span className={`inline-flex ${className}`}>
      <StatusPill domain="job" value={statusValue(row)} className="whitespace-nowrap" />
      {row.days !== null ? <span className={`whitespace-nowrap text-ui-sm ${row.stuck ? 'font-semibold' : 'font-normal'}`}>{daysWords(row.days)}</span> : null}
    </span>
  )
}

const owedWords = (r: ProjectListRow) => (r.owedCents == null ? null : r.owedCents === 0 ? 'Paid' : wholeDollars(r.owedCents))

/** What the search looks in: name, address, crew, closer, trades and the status in words. */
const searchTextOf = (r: ProjectListRow) => [r.customer, r.address, r.next?.crew, r.closer, ...r.trades.map((t) => t.label), statusMeta('job', statusValue(r)).label].filter(Boolean).join(' ')

/** Price and what is left, on a phone. */
function MoneyLine({ row }: { row: ProjectListRow }) {
  if (!row.valueCents) return null
  return <span className="whitespace-nowrap font-semibold tabular-nums">{wholeDollars(row.valueCents)}{row.owedCents == null ? null : <span className="font-normal"> · {row.owedCents ? `${wholeDollars(row.owedCents)} owed` : 'Paid'}</span>}</span>
}

export type ProjectsViewProps = {
  rows: ProjectListRow[]
  /** The company's own trades to filter by (active ones, plus any on a listed project). */
  trades: TradeChip[]
  projectsError: string | null
  /** Keys the remembered status filter per person on a shared device. */
  userId: string
  /** lib/projects-list-db.ts `projectsAccess`: dates and prices / owed on a row / dollar totals on the tiles. The server leaves off what is false. */
  showWork: boolean
  showOwed: boolean
  showTotals: boolean
}

/** The Projects list screen. Presentational only: the page loads the data, the phone check renders it with fixtures. */
export default function ProjectsView({ rows, trades, projectsError, userId, showWork, showOwed, showTotals }: ProjectsViewProps) {
  const [view, setView] = useState<ProjectView>('active')
  const [order, setOrder] = useState<ProjectOrder>('newest')
  const [trade, setTrade] = useState('')
  // The list owns the search box; `cleared` remounts it, which is how "Show active projects" empties the box.
  const [search, setSearch] = useState('')
  const [cleared, setCleared] = useState(0)
  const storageKey = `capitol-projects-status:${userId}`

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(storageKey)
      if (isProjectFilter(saved)) setView(saved)
    } catch {
      // Private mode: the default stands.
    }
  }, [storageKey])

  /** Shows a list without remembering it: a tile, or the place a search found something. */
  function look(next: ProjectView, first: ProjectOrder = 'newest') {
    setView(next)
    setOrder(first)
  }

  /** A tab: this is how the person wants the page to open next time. */
  function choose(next: ProjectFilter) {
    look(next)
    try {
      window.localStorage.setItem(storageKey, next)
    } catch {
      // Not remembered; still applied.
    }
  }

  const ofTrade = (list: ProjectListRow[]) => (trade ? list.filter((r) => r.trades.some((t) => t.slug === trade)) : list)
  const ordered = orderProjects(rows, order)
  const shown = ofTrade(ordered).filter((r) => inProjectView(r, view))
  const sameCloser = new Set(rows.map((r) => r.closer)).size <= 1

  // Nothing to list: where the search did find something, else the way back. None of these change how the page opens next time.
  const found = search ? ofTrade(rows).filter((r) => hasWords(searchTextOf(r), search)) : []
  const places = PROJECT_FILTERS.filter((f) => f !== 'all' && found.some((r) => r.bucket === f))
  const clear = () => { look('active'); setTrade(''); setSearch(''); setCleared((n) => n + 1) }
  const empty = ((): { title: string; body?: string; action?: ReactNode } => {
    if (projectsError && rows.length === 0) return { title: 'Projects are not showing' }
    if (rows.length === 0) return { title: 'No projects yet', body: 'A project shows up here once a customer signs the agreement or approves the quote.' }
    if (found.length > 0) {
      const place: ProjectFilter = places.length === 1 ? places[0] : 'all'
      return { title: `${count(found.length, 'match', 'matches')} in ${FILTER_LABELS[place]}`, action: <Button variant="secondary" onClick={() => look(place)}>{found.length === 1 ? 'Show it' : 'Show them'}</Button> }
    }
    if (search) return { title: 'No projects match', action: <Button variant="secondary" onClick={clear}>Show active projects</Button> }
    if (trade) return { title: `No ${VIEW_WORDS[view]}projects for this trade`, action: <Button variant="secondary" onClick={() => setTrade('')}>Show all trades</Button> }
    const title = view === 'owed' ? 'Nothing left to collect' : view === 'stuck' ? 'Nothing is on hold or stuck' : view === 'week' ? 'Nothing starts this week' : `No ${VIEW_WORDS[view]}projects`
    return { title, action: view === 'active' ? <Button variant="secondary" onClick={() => look('all')}>Show all projects</Button> : <Button variant="secondary" onClick={() => look('active')}>Show active projects</Button> }
  })()

  // Every number is the rows its tap lists: same search, same trade, same rule. A tile looks at the list for a moment, so it is not remembered.
  const tiles = (api: TableApi<ProjectListRow>): StatTile[] => {
    const list = ofTrade(api.matching({}))
    const of = (v: ProjectView) => list.filter((r) => inProjectView(r, v))
    const active = of('active')
    const owed = of('owed')
    const stuck = of('stuck')
    const week = of('week')
    const held = stuck.filter((r) => statusValue(r) === 'on_hold').length
    const noCrew = week.filter((r) => !r.next?.crew).length
    const finished = owed.filter((r) => r.bucket === 'done')
    // The list opens on the tile's worst first, whatever column it was sorted by.
    const tile = (v: ProjectView, first: ProjectOrder) => ({ key: v, selected: view === v, keepHint: true, onClick: () => { api.clearSort(); if (v === 'active') choose('active'); else if (view === v) look('active'); else look(v, first) } })
    const owedUnread = rows.some((r) => r.valueCents) && rows.every((r) => r.owedCents == null)
    const onFinished = finished.length === 0 ? undefined : `${showTotals ? wholeDollars(sum(finished, (r) => r.owedCents)) : finished.length} on finished work`
    const hint = (...parts: Array<string | false>) => parts.filter(Boolean).join(', ') || undefined
    return [
      { ...tile('active', 'newest'), label: 'Active', icon: 'jobs', value: active.length, hint: showTotals && active.length > 0 ? `${wholeDollars(sum(active, (r) => r.valueCents))} sold` : undefined },
      ...(showOwed
        ? [showTotals
            ? { ...tile('owed', 'owed'), label: 'Left to collect', icon: 'money', money: true as const, value: owedUnread ? null : wholeDollars(sum(owed, (r) => r.owedCents)), hint: onFinished }
            : { ...tile('owed', 'owed'), label: 'Left to collect', icon: 'money', value: owedUnread ? null : owed.length, hint: onFinished }]
        : []),
      ...(showWork
        ? [
            { ...tile('stuck', 'stuck'), label: 'On hold or stuck', icon: 'stuck', value: stuck.length, hint: hint(held > 0 && `${held} on hold`, stuck.length > held && `${stuck.length - held} stuck`) },
            { ...tile('week', 'week'), label: 'Starting this week', icon: 'schedule', value: week.length, hint: hint(noCrew > 0 && `${noCrew} with no crew yet`) },
          ]
        : []),
    ]
  }

  const statusOrder = (r: ProjectListRow) => (JOB_STATUSES as readonly string[]).indexOf(statusValue(r))
  const blankLast = { sortUndefined: 'last' as const }
  const columns: ColumnDef<ProjectListRow, any>[] = [
    {
      id: 'customer', header: 'Customer', accessorFn: (r) => r.customer,
      cell: ({ row }) => <span className="block sm:min-w-[11.5rem]"><span title={row.original.customer} className="line-clamp-2 leading-snug">{row.original.customer}</span>{row.original.address ? <ShortAddress address={row.original.address} /> : null}</span>,
      meta: { mobile: 'title', mobileCell: (r: ProjectListRow) => r.customer },
    },
    { id: 'address', header: 'Address', accessorFn: (r) => r.address ?? '', meta: { desktop: 'hidden', mobile: 'line', mobileCell: (r: ProjectListRow) => (r.address ? <ShortAddress address={r.address} /> : null) } },
    { id: 'type', header: 'Trade', accessorFn: (r) => r.trades.map((t) => t.label).join(', ') || undefined, ...blankLast, cell: ({ row }) => (row.original.trades.length ? <TradeChips trades={row.original.trades} all={trades} /> : null), meta: { mobile: 'pill', mobileCell: (r: ProjectListRow) => <><MoneyLine row={r} />{r.trades.length ? <TradeChips trades={r.trades} all={trades} /> : null}</> } },
    {
      id: 'status', header: 'Status', accessorFn: (r) => statusMeta('job', statusValue(r)).label,
      // In the order a job moves; in one status, the one that has sat longest first.
      sortingFn: (a, b) => statusOrder(a.original) - statusOrder(b.original) || (b.original.sitting ?? -1) - (a.original.sitting ?? -1),
      cell: ({ row }) => <StatusCell row={row.original} className="flex-wrap items-center gap-x-2 min-[1400px]:flex-nowrap" />,
      meta: { mobile: 'end', mobileCell: (r: ProjectListRow) => <StatusCell row={r} className="flex-col items-end gap-0.5" /> },
    },
    ...(showWork
      ? ([
          { id: 'next', header: 'Next date', accessorFn: (r) => r.next?.date, ...blankLast, cell: ({ row }) => <NextCell row={row.original} />, meta: { mobile: 'line', mobileCell: (r: ProjectListRow) => (r.next || wantsDate(r) ? <NextLine row={r} /> : null) } },
          {
            id: 'value', header: 'Value', accessorFn: (r) => (r.valueCents ? r.valueCents / 100 : undefined), ...blankLast, sortDescFirst: true, cell: ({ row }) => (row.original.valueCents ? wholeDollars(row.original.valueCents) : null),
            meta: { align: 'right' },
          },
        ] satisfies ColumnDef<ProjectListRow, any>[])
      : []),
    ...(showOwed ? ([{ id: 'owed', header: 'Owed', accessorFn: (r) => (r.owedCents == null ? undefined : r.owedCents / 100), ...blankLast, sortDescFirst: true, cell: ({ row }) => owedWords(row.original), meta: { align: 'right' } }] satisfies ColumnDef<ProjectListRow, any>[]) : []),
    ...(sameCloser ? [] : ([{ id: 'closer', header: 'Closer', accessorFn: (r) => r.closer ?? undefined, ...blankLast, cell: ({ row }) => <span title={row.original.closer ?? undefined} className="block max-w-[4.9rem] truncate text-ui-sm min-[1400px]:max-w-[6.5rem] min-[1600px]:max-w-none">{row.original.closer}</span> }] satisfies ColumnDef<ProjectListRow, any>[])),
  ]

  const controls = (api: TableApi<ProjectListRow>) => {
    const list = ofTrade(api.matching({}))
    return (
      <>
        <Segmented<ProjectView>
          label="Status"
          className="flex w-full max-sm:order-first sm:w-fit max-sm:[&>button]:flex-auto max-sm:[&>button]:px-1"
          value={view}
          onChange={(v) => { api.clearSort(); choose(v as ProjectFilter) }}
          items={PROJECT_FILTERS.map((f) => ({
            value: f,
            label: (
              <span className="flex items-center gap-1 sm:gap-1.5">
                {FILTER_LABELS[f]} <span className={`tabular-nums ${f === 'all' ? 'max-[374px]:hidden' : ''}`}>{list.filter((r) => inProjectView(r, f)).length}</span>
              </span>
            ),
          }))}
        />
        {trades.length > 0 ? (
          <Select aria-label="Trade" value={trade} onChange={(e) => setTrade(e.target.value)} className="max-sm:min-w-0 max-sm:flex-1 sm:w-40">
            <option value="">All trades</option>
            {trades.map((t) => (
              <option key={t.slug} value={t.slug}>{t.label}</option>
            ))}
          </Select>
        ) : null}
        {/* A phone has no column headers to sort by. */}
        <Select aria-label="Sort" value={order} onChange={(e) => { api.clearSort(); setOrder(e.target.value as ProjectOrder) }} className="min-w-0 flex-1 sm:hidden">
          <option value="newest">Newest</option>
          {showWork ? <option value="stuck">Longest wait</option> : null}
          {showWork ? <option value="week">Soonest</option> : null}
          {showOwed ? <option value="owed">Most owed</option> : null}
          <option value="name">Name</option>
        </Select>
      </>
    )
  }

  return (
    <PageShell width="list">
      <PageHeader title="Projects" className="pb-0" />
      {projectsError ? <p role="alert" className="text-ui-base font-medium text-danger">{projectsError}</p> : null}
      <DataTable
        key={cleared}
        onStateChange={(s) => setSearch(s.search)}
        columns={columns}
        data={shown}
        universe={ordered}
        searchText={searchTextOf}
        quietBar
        getRowId={(r) => r.id}
        getRowHref={(r) => `/projects/${r.id}`}
        searchPlaceholder="Name, address or crew"
        dense
        sortHints
        phoneRows={20}
        noun={['project', 'projects']}
        above={(api) => (rows.length === 0 ? null : <StatTiles tiles={tiles(api)} fill phoneGrid />)}
        toolbar={rows.length === 0 ? null : controls}
        empty={empty}
      />
    </PageShell>
  )
}
