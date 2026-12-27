'use client'

import { useEffect, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'

import { StatusPill } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataTable, type TableApi } from '@/components/ui/data-table'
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
import { PROJECT_FILTERS, STUCK_DAYS, inProjectView, isProjectFilter, isStuckProject, type ProjectFilter, type ProjectListRow, type ProjectView, type TradeChip } from '@/lib/projects-list'

const FILTER_LABELS: Record<ProjectFilter, string> = { all: 'All', active: 'Active', done: 'Done', cancelled: 'Cancelled' }
const VIEW_WORDS: Record<ProjectView, string> = { all: '', active: 'active ', done: 'done ', cancelled: 'cancelled ', owed: '', stuck: '', week: '' }

/** A long trade name is cut on a small computer screen (whole on hover), so the row stays short. */
function TradeChips({ trades, all }: { trades: TradeChip[]; all: TradeChip[] }) {
  return (
    <span className="flex flex-wrap gap-1" data-testid="trade-chips">
      {trades.map((t) => (
        <TradeDotChip key={t.slug} slug={t.slug} list={all} title={t.label} className="max-w-full sm:max-w-[7rem] min-[1400px]:max-w-[8.25rem] min-[1600px]:max-w-full">
          <span className="min-w-0 sm:truncate">{t.label}</span>
        </TradeDotChip>
      ))}
    </span>
  )
}

const statusValue = (r: ProjectListRow) => r.status.replace(/ /g, '_')
const daysWords = (days: number) => (days === 0 ? 'since today' : `${days} day${days === 1 ? '' : 's'}`)
const wholeDollars = (cents: number) => formatMoney(Math.round(cents / 100), { whole: true })
const sum = (rows: ProjectListRow[], of: (r: ProjectListRow) => number | null | undefined) => rows.reduce((n, r) => n + (of(r) ?? 0), 0)
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Street and town on one line: a long street is cut, never the town. The state and ZIP are on the project itself. */
function ShortAddress({ address }: { address: string }) {
  const street = address.split(',')[0].trim()
  const town = townOf(address)
  return (
    <span title={address} className="flex max-w-[10rem] whitespace-nowrap text-ui-sm font-normal leading-snug text-ink-muted min-[1400px]:max-w-[13rem] min-[1600px]:max-w-[18rem]">
      <span className="truncate">{town && town !== street ? street : address}</span>
      {town && town !== street ? <span className="shrink-0">&nbsp;· {town}</span> : null}
    </span>
  )
}

/** The next day and who is on it, in two lines. */
function NextCell({ row }: { row: ProjectListRow }) {
  if (!row.next) return null
  return (
    <span className="block whitespace-nowrap">
      <span className="block leading-snug">{formatDateWeekday(row.next.date)}</span>
      <span className="block max-w-[7.5rem] truncate min-[1400px]:max-w-[9rem] text-ui-sm leading-snug text-ink-muted min-[1600px]:max-w-[12rem]">{[row.next.passed ? 'Date passed' : '', row.next.crew ?? 'No crew yet'].filter(Boolean).join(' · ')}</span>
    </span>
  )
}

/** The status and how long it has been that. Seven days or more with nothing booked reads heavier. */
function StatusCell({ row, className }: { row: ProjectListRow; className: string }) {
  return (
    <span className={`inline-flex ${className}`}>
      <StatusPill domain="job" value={statusValue(row)} className="whitespace-nowrap" />
      {row.days !== null ? <span className={`whitespace-nowrap text-ui-sm ${isStuckProject(row) ? 'font-semibold' : 'font-normal'}`}>{daysWords(row.days)}</span> : null}
    </span>
  )
}

const owedWords = (r: ProjectListRow) => (r.owedCents == null ? null : r.owedCents === 0 ? 'Paid' : wholeDollars(r.owedCents))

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
  const [trade, setTrade] = useState('')
  // The list owns the search box; `cleared` remounts it, which is how "Show all projects" empties the box too.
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

  function choose(next: ProjectFilter) {
    setView(next)
    try {
      window.localStorage.setItem(storageKey, next)
    } catch {
      // Not remembered; still applied.
    }
  }

  const ofTrade = (list: ProjectListRow[]) => (trade ? list.filter((r) => r.trades.some((t) => t.slug === trade)) : list)
  const shown = ofTrade(rows).filter((r) => inProjectView(r, view))
  const empty = rows.length === 0 ? 'No projects yet' : search ? 'No projects match' : view === 'owed' ? 'Nothing is owed' : view === 'stuck' ? 'Nothing is on hold or stuck' : view === 'week' ? 'Nothing starts this week' : `No ${VIEW_WORDS[view]}projects${trade ? ' for this trade' : ''}`

  // Every number is the rows its tap lists: same search, same trade, same rule. A tile looks at the list for a moment, so it is not remembered.
  const tiles = (api: TableApi<ProjectListRow>): StatTile[] => {
    const list = ofTrade(api.matching({}))
    const of = (v: ProjectView) => list.filter((r) => inProjectView(r, v))
    const active = of('active')
    const owed = of('owed')
    const stuck = of('stuck')
    const week = of('week')
    const held = stuck.filter((r) => r.status === 'on_hold').length
    const noCrew = week.filter((r) => !r.next?.crew).length
    const finished = sum(owed.filter((r) => r.bucket === 'done'), (r) => r.owedCents)
    const tile = (v: ProjectView) => ({ key: v, selected: view === v, onClick: () => (v === 'active' ? choose('active') : setView(view === v ? 'active' : v)) })
    const owedUnread = rows.some((r) => r.valueCents) && rows.every((r) => r.owedCents == null)
    return [
      { ...tile('active'), label: 'Active', value: active.length, ...(showTotals ? { hint: `${wholeDollars(sum(active, (r) => r.valueCents))} sold`, keepHint: true } : {}) },
      ...(showOwed
        ? [showTotals
            ? { ...tile('owed'), label: 'Still owed', money: true as const, value: owedUnread ? null : wholeDollars(sum(owed, (r) => r.owedCents)), hint: `${wholeDollars(finished)} on finished work`, keepHint: true }
            : { ...tile('owed'), label: 'Still owed', value: owedUnread ? null : owed.length }]
        : []),
      ...(showWork
        ? [
            { ...tile('stuck'), label: 'On hold or stuck', value: stuck.length, hint: `${held} on hold, ${stuck.length - held} at ${STUCK_DAYS}+ days`, keepHint: true },
            { ...tile('week'), label: 'Starting this week', value: week.length, hint: noCrew > 0 ? `${noCrew} with no crew yet` : undefined, keepHint: true },
          ]
        : []),
    ]
  }

  const statusOrder = (r: ProjectListRow) => (JOB_STATUSES as readonly string[]).indexOf(statusValue(r))
  const blankLast = { sortUndefined: 'last' as const }
  const columns: ColumnDef<ProjectListRow, any>[] = [
    {
      id: 'customer', header: 'Customer', accessorFn: (r) => r.customer,
      cell: ({ row }) => <span className="block"><span className="block leading-snug">{row.original.customer}</span>{row.original.address ? <ShortAddress address={row.original.address} /> : null}</span>,
      meta: { mobile: 'title', mobileCell: (r: ProjectListRow) => r.customer },
    },
    { id: 'address', header: 'Address', accessorFn: (r) => r.address ?? '', meta: { desktop: 'hidden', mobile: 'line', mobileCell: (r: ProjectListRow) => (r.address ? <span className="block whitespace-normal break-words">{r.address}</span> : null) } },
    { id: 'type', header: 'Trade', accessorFn: (r) => r.trades.map((t) => t.label).join(', ') || undefined, ...blankLast, cell: ({ row }) => (row.original.trades.length ? <TradeChips trades={row.original.trades} all={trades} /> : null), meta: { mobile: 'pill' } },
    {
      id: 'status', header: 'Status', accessorFn: (r) => statusMeta('job', statusValue(r)).label,
      // In the order a job moves; in one status, the one that has sat longest first.
      sortingFn: (a, b) => statusOrder(a.original) - statusOrder(b.original) || (b.original.days ?? -1) - (a.original.days ?? -1),
      cell: ({ row }) => <StatusCell row={row.original} className="flex-wrap items-center gap-x-2 min-[1400px]:flex-nowrap" />,
      meta: { mobile: 'end', mobileCell: (r: ProjectListRow) => <StatusCell row={r} className="flex-col items-end gap-0.5" /> },
    },
    ...(showWork
      ? ([
          { id: 'next', header: 'Next date', accessorFn: (r) => r.next?.date, ...blankLast, cell: ({ row }) => <NextCell row={row.original} />, meta: { mobile: 'line', mobileCell: (r: ProjectListRow) => (r.next ? [r.next.passed ? `${formatDateWeekday(r.next.date)}, date passed` : formatDateWeekday(r.next.date), r.next.crew ?? 'No crew yet'].join(' · ') : null) } },
          {
            id: 'value', header: 'Value', accessorFn: (r) => (r.valueCents ? r.valueCents / 100 : undefined), ...blankLast, sortDescFirst: true, cell: ({ row }) => (row.original.valueCents ? wholeDollars(row.original.valueCents) : null),
            meta: { align: 'right', mobile: 'line', mobileCell: (r: ProjectListRow) => (r.valueCents ? <span className="font-semibold tabular-nums">{wholeDollars(r.valueCents)}{owedWords(r) ? <span className="font-normal"> · {r.owedCents ? `${wholeDollars(r.owedCents)} owed` : 'Paid'}</span> : null}</span> : null) },
          },
        ] satisfies ColumnDef<ProjectListRow, any>[])
      : []),
    ...(showOwed ? ([{ id: 'owed', header: 'Owed', accessorFn: (r) => (r.owedCents == null ? undefined : r.owedCents / 100), ...blankLast, sortDescFirst: true, cell: ({ row }) => owedWords(row.original), meta: { align: 'right' } }] satisfies ColumnDef<ProjectListRow, any>[]) : []),
    { id: 'closer', header: 'Closer', accessorFn: (r) => r.closer ?? undefined, ...blankLast, cell: ({ row }) => <span title={row.original.closer ?? undefined} className="block max-w-[5rem] truncate text-ui-sm min-[1400px]:max-w-[6.5rem] min-[1600px]:max-w-none">{row.original.closer}</span> },
  ]

  const controls = (api: TableApi<ProjectListRow>) => {
    const list = ofTrade(api.matching({}))
    return (
      <>
        <Segmented<ProjectView>
          label="Status"
          className="flex w-full max-sm:order-first sm:w-fit"
          value={view}
          onChange={(v) => choose(v as ProjectFilter)}
          items={PROJECT_FILTERS.map((f) => ({
            value: f,
            label: (
              <span className="flex flex-col items-center leading-tight sm:flex-row sm:gap-1.5">
                {FILTER_LABELS[f]} <span className="tabular-nums">{list.filter((r) => inProjectView(r, f)).length}</span>
              </span>
            ),
          }))}
        />
        {trades.length > 0 ? (
          <Select aria-label="Trade" value={trade} onChange={(e) => setTrade(e.target.value)} className="max-sm:w-[8.25rem] sm:w-40">
            <option value="">All trades</option>
            {trades.map((t) => (
              <option key={t.slug} value={t.slug}>{t.label}</option>
            ))}
          </Select>
        ) : null}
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
        universe={rows}
        getRowId={(r) => r.id}
        getRowHref={(r) => `/projects/${r.id}`}
        searchPlaceholder="Search"
        searchBeside
        dense
        sortHints
        phoneRows={20}
        noun={['project', 'projects']}
        above={(api) => (api.blank ? null : <StatTiles tiles={tiles(api)} fill />)}
        toolbar={controls}
        empty={{
          title: projectsError && rows.length === 0 ? 'Projects are not showing' : empty,
          action: rows.length > 0 && (view !== 'all' || trade !== '' || search !== '') ? <Button variant="secondary" onClick={() => { choose('all'); setTrade(''); setSearch(''); setCleared((n) => n + 1) }}>Show all projects</Button> : undefined,
        }}
      />
    </PageShell>
  )
}
