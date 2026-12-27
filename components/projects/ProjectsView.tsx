'use client'

import { useEffect, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'

import { StatusPill } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { Select } from '@/components/ui/field'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { Segmented } from '@/components/ui/segmented'
import { TradeChip as TradeDotChip } from '@/components/ui/trade-chip'
import { statusMeta } from '@/lib/status'
import { PROJECT_FILTERS, isProjectFilter, type ProjectFilter, type ProjectListRow, type TradeChip } from '@/lib/projects-list'

const FILTER_LABELS: Record<ProjectFilter, string> = { all: 'All', active: 'Active', done: 'Done', cancelled: 'Cancelled' }

function TradeChips({ trades, all }: { trades: TradeChip[]; all: TradeChip[] }) {
  return (
    <span className="flex flex-wrap gap-1" data-testid="trade-chips">
      {trades.map((t) => (
        <TradeDotChip key={t.slug} slug={t.slug} list={all}>
          {t.label}
        </TradeDotChip>
      ))}
    </span>
  )
}

export type ProjectsViewProps = {
  rows: ProjectListRow[]
  /** The company's own trades to filter by (active ones, plus any on a listed project). */
  trades: TradeChip[]
  projectsError: string | null
  /** Keys the remembered status filter per person on a shared device. */
  userId: string
}

/** The Projects list screen. Presentational only: the page loads the data, the phone check renders it with fixtures. */
export default function ProjectsView({ rows, trades, projectsError, userId }: ProjectsViewProps) {
  const [filter, setFilter] = useState<ProjectFilter>('all')
  const [trade, setTrade] = useState('')
  // The list owns the search box; `cleared` remounts it, which is how "Show all projects" empties the box too.
  const [search, setSearch] = useState('')
  const [cleared, setCleared] = useState(0)
  const storageKey = `capitol-projects-status:${userId}`

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(storageKey)
      if (isProjectFilter(saved)) setFilter(saved)
    } catch {
      // Private mode: the default stands.
    }
  }, [storageKey])

  function choose(next: ProjectFilter) {
    setFilter(next)
    try {
      window.localStorage.setItem(storageKey, next)
    } catch {
      // Not remembered; still applied.
    }
  }

  const ofTrade = trade ? rows.filter((r) => r.trades.some((t) => t.slug === trade)) : rows
  const shown = filter === 'all' ? ofTrade : ofTrade.filter((r) => r.bucket === filter)
  const empty = rows.length === 0 ? 'No projects yet' : search ? 'No projects match' : `No ${filter === 'all' ? '' : `${FILTER_LABELS[filter].toLowerCase()} `}projects${trade ? ' for this trade' : ''}`

  const columns: ColumnDef<ProjectListRow, any>[] = [
    { id: 'customer', header: 'Customer', accessorFn: (r) => r.customer, meta: { mobile: 'title' } },
    { id: 'address', header: 'Address', accessorFn: (r) => r.address ?? '', cell: ({ row }) => row.original.address || '—', meta: { mobile: 'line', mobileCell: (r: ProjectListRow) => <span className="block whitespace-normal break-words">{r.address}</span> } },
    { id: 'closer', header: 'Closer', accessorFn: (r) => r.closer, meta: { mobile: 'line', mobileCell: (r: ProjectListRow) => `Closer: ${r.closer}` } },
    { id: 'type', header: 'Type', accessorFn: (r) => r.trades.map((t) => t.label).join(', '), cell: ({ row }) => (row.original.trades.length ? <TradeChips trades={row.original.trades} all={trades} /> : '—'), meta: { mobile: 'pill', mobileCell: (r: ProjectListRow) => (r.trades.length ? <TradeChips trades={r.trades} all={trades} /> : null) } },
    { id: 'status', header: 'Status', accessorFn: (r) => statusMeta('job', r.status.replace(/ /g, '_')).label, cell: ({ row }) => <StatusPill domain="job" value={row.original.status.replace(/ /g, '_')} className="whitespace-nowrap" />, meta: { mobile: 'end' } },
  ]

  return (
    <PageShell width="list">
      <PageHeader title="Projects" className="pb-0" />
      {projectsError ? <p role="alert" className="text-ui-base font-medium text-danger">Query error: {projectsError}</p> : null}
      <Segmented<ProjectFilter>
        label="Status"
        className="flex w-full sm:w-fit"
        value={filter}
        onChange={choose}
        items={PROJECT_FILTERS.map((f) => ({
          value: f,
          label: (
            <span className="flex flex-col items-center leading-tight sm:flex-row sm:gap-1.5">
              {FILTER_LABELS[f]} <span className="tabular-nums">{f === 'all' ? ofTrade.length : ofTrade.filter((r) => r.bucket === f).length}</span>
            </span>
          ),
        }))}
      />
      <DataTable
        key={cleared}
        onStateChange={(s) => setSearch(s.search)}
        columns={columns}
        data={shown}
        universe={rows}
        getRowId={(r) => r.id}
        getRowHref={(r) => `/projects/${r.id}`}
        searchPlaceholder="Search projects"
        noun={['project', 'projects']}
        toolbar={trades.length > 0 ? (
          <Select aria-label="Trade" value={trade} onChange={(e) => setTrade(e.target.value)} className="w-full sm:w-56">
            <option value="">All trades</option>
            {trades.map((t) => (
              <option key={t.slug} value={t.slug}>{t.label}</option>
            ))}
          </Select>
        ) : null}
        empty={{
          title: empty,
          action: rows.length > 0 && (filter !== 'all' || trade !== '' || search !== '') ? <Button variant="secondary" onClick={() => { choose('all'); setTrade(''); setSearch(''); setCleared((n) => n + 1) }}>Show all projects</Button> : undefined,
        }}
      />
    </PageShell>
  )
}
