'use client'

import { categoryColor } from '@/lib/color-code'
import { statusPillClass } from '@/lib/status'
import Link from 'next/link'
import { useEffect, useState } from 'react'

import Nav from '@/components/Nav'
import { Button } from '@/components/ui/button'
import { PROJECT_FILTERS, isProjectFilter, type ProjectFilter, type ProjectListRow, type TradeChip } from '@/lib/projects-list'

const FILTER_LABELS: Record<ProjectFilter, string> = { all: 'All', active: 'Active', done: 'Done', cancelled: 'Cancelled' }

/** The row's status word ("on hold", "complete") is a job status with spaces. */
const statusBadgeClass = (status: string) => statusPillClass('job', status.replace(/ /g, '_'))

function chipStyle(slug: string, all: TradeChip[]) {
  const c = categoryColor('trade', slug, all)
  return { backgroundColor: c.fill, color: c.ink, borderColor: c.line }
}

function TradeChips({ trades, all }: { trades: TradeChip[]; all: TradeChip[] }) {
  if (trades.length === 0) return <span className="text-sm text-gray-700">—</span>
  return (
    <span className="flex flex-wrap gap-1" data-testid="trade-chips">
      {trades.map((t) => (
        <span key={t.slug} className="rounded-full border px-2 py-0.5 text-sm font-medium" style={chipStyle(t.slug, all)}>
          {t.label}
        </span>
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
  const empty = rows.length === 0 ? 'No projects yet' : `No ${filter === 'all' ? '' : `${FILTER_LABELS[filter].toLowerCase()} `}projects${trade ? ' for this trade' : ''}`
  const showAll = shown.length === 0 && rows.length > 0 && (filter !== 'all' || trade !== '') && (
    <button type="button" onClick={() => { choose('all'); setTrade('') }} className="mt-2 min-h-[44px] rounded-lg border border-gray-400 bg-white px-4 text-sm font-semibold text-gray-900">
      Show all projects
    </button>
  )

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        <div className="mb-4">
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Projects</h1>
          <p className="mt-1 text-sm text-gray-700">Closer is from the linked opportunity when available, otherwise project owner.</p>
          {projectsError && <p className="mt-2 text-sm text-red-700 font-medium">Query error: {projectsError}</p>}
        </div>

        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="grid grid-cols-4 gap-1 sm:flex" role="group" aria-label="Status">
            {PROJECT_FILTERS.map((f) => (
              <Button key={f} variant={filter === f ? 'primary' : 'secondary'} aria-pressed={filter === f} onClick={() => choose(f)} className="min-h-[44px] flex-col gap-0 px-1 sm:flex-row sm:gap-1 sm:px-4">
                {FILTER_LABELS[f]}
                <span className="text-sm font-medium">{f === 'all' ? ofTrade.length : ofTrade.filter((r) => r.bucket === f).length}</span>
              </Button>
            ))}
          </div>
          {trades.length > 0 && (
            <select aria-label="Trade" value={trade} onChange={(e) => setTrade(e.target.value)} className="min-h-[44px] w-full rounded-lg border border-gray-400 bg-white px-3 text-base text-gray-900 sm:w-56">
              <option value="">All trades</option>
              {trades.map((t) => (
                <option key={t.slug} value={t.slug}>{t.label}</option>
              ))}
            </select>
          )}
        </div>

        <div className="md:hidden space-y-2">
          {shown.length > 0 ? (
            shown.map((row) => (
              <Link key={row.id} href={`/projects/${row.id}`} data-testid="project-card" className="block bg-white rounded-lg border border-gray-200 px-3 py-3 active:bg-gray-50">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 break-words font-semibold text-gray-900 text-[15px] leading-snug">{row.customer}</span>
                  <span className={`shrink-0 px-2 py-0.5 text-sm font-medium rounded-full capitalize ${statusBadgeClass(row.status)}`}>{row.status}</span>
                </div>
                {row.address && <p className="mt-0.5 text-sm text-gray-700 line-clamp-2">{row.address}</p>}
                <div className="mt-2">
                  <TradeChips trades={row.trades} all={trades} />
                </div>
                <p className="mt-2 text-sm text-gray-700">
                  Closer <span className="font-semibold text-gray-900">{row.closer}</span>
                </p>
              </Link>
            ))
          ) : (
            <div className="text-center text-gray-700 py-10 text-sm">
              <p>{empty}</p>
              {showAll}
            </div>
          )}
        </div>

        <div className="hidden md:block bg-white rounded-lg border border-gray-200 overflow-hidden">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                {['Customer', 'Address', 'Closer', 'Type', 'Status'].map((h) => (
                  <th key={h} className="px-4 py-2.5 text-left text-sm font-semibold text-gray-700 uppercase tracking-wide">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {shown.length > 0 ? (
                shown.map((row) => (
                  <tr key={row.id} data-testid="project-row" className="hover:bg-gray-50/80">
                    <td className="px-4 py-2.5">
                      <Link href={`/projects/${row.id}`} className="text-sm font-medium text-brand-700 hover:text-brand-900">{row.customer}</Link>
                    </td>
                    <td className="px-4 py-2.5 max-w-[240px]">
                      <span className="text-sm text-gray-700 line-clamp-2">{row.address || '—'}</span>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span className="text-sm text-gray-900">{row.closer}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <TradeChips trades={row.trades} all={trades} />
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span className={`text-sm font-medium px-2 py-0.5 rounded-full capitalize ${statusBadgeClass(row.status)}`}>{row.status}</span>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-gray-700">
                    <p>{empty}</p>
                    {showAll}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
