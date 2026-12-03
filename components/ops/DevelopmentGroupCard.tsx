'use client'

import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'

import type { OpsBoardJob } from '@/lib/ops-board-types'
import { formatDate } from '@/lib/format'
import { isJobPastDue } from '@/lib/job-status'

/** "4 jobs · 4 lots": every job counted, lots counted by distinct lot number (a job with no lot number is one lot). */
export function developmentCountLabel(jobs: Array<{ id: string; development?: { lot: string | null } | null }>): string {
  const lots = new Set(jobs.map((j) => (j.development?.lot ? `lot:${j.development.lot}` : `job:${j.id}`)))
  return `${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'} · ${lots.size} ${lots.size === 1 ? 'lot' : 'lots'}`
}

/**
 * Job Board: a builder's lots in one development, in one stage, as ONE card ("Oak Ridge · 40 lots"). "Show lots" opens the
 * normal job cards underneath; "Open development" goes to the lot-by-trade grid (/ops/developments).
 */
export default function DevelopmentGroupCard({
  name,
  builder,
  customerId,
  jobs,
  renderJob,
  forceOpen = false,
}: {
  name: string
  builder: string | null
  customerId: string | null
  jobs: OpsBoardJob[]
  renderJob: (job: OpsBoardJob) => ReactNode
  /** A search or chip filter is active: show what matched without a tap. */
  forceOpen?: boolean
}) {
  // Collapsed by default: one row until tapped. Nothing is remembered. It opens by itself (lots shown) while a search or chip
  // filter is active or when it holds a flagged job (overdue / urgent / stuck), so a match is never hidden behind a tap.
  const [tapExpanded, setExpanded] = useState<boolean | null>(null)
  const [tapOpen, setOpen] = useState<boolean | null>(null)
  const dates = jobs.map((j) => j.scheduled_date).filter((d): d is string => Boolean(d)).sort()
  const overdue = jobs.filter((j) => isJobPastDue(j)).length
  const urgent = jobs.filter((j) => j.priority === 'urgent').length
  const stuck = jobs.filter((j) => j.catch_up?.stuck).length
  const flags = [overdue && `${overdue} overdue`, urgent && `${urgent} urgent`, stuck && `${stuck} stuck`].filter(Boolean).join(' · ')
  const autoOpen = forceOpen || Boolean(overdue || urgent || stuck)
  // A filter turning on wins over an earlier tap-closed: the match must show. The person can still close it afterwards.
  useEffect(() => {
    if (forceOpen) {
      setExpanded(null)
      setOpen(null)
    }
  }, [forceOpen])
  const expanded = tapExpanded ?? autoOpen
  const open = tapOpen ?? autoOpen
  const lots = jobs.map((j) => j.development?.lot).filter((l): l is string => Boolean(l))
  const href = `/ops/developments?development=${encodeURIComponent(name)}${customerId ? `&customer=${encodeURIComponent(customerId)}` : ''}`
  return (
    <div className="rounded-lg border-2 border-gray-300 bg-white p-3 shadow-sm">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        aria-label={`${name}, ${developmentCountLabel(jobs)}. ${expanded ? 'Collapse' : 'Expand'}`}
        className="flex min-h-[44px] w-full items-center justify-between gap-2 text-left"
      >
        <span className="min-w-0">
          <span className="block truncate text-base font-semibold text-[#2c2c2a]">{name}</span>
          {builder && <span className="block truncate text-sm text-[#2c2c2a]">{builder}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="rounded-full bg-gray-900 px-2.5 py-1 text-sm font-semibold text-white">{developmentCountLabel(jobs)}</span>
          <span aria-hidden="true" className={`text-[#2c2c2a] transition-transform ${expanded ? 'rotate-180' : ''}`}>▾</span>
        </span>
      </button>
      {flags && <p className="mt-1 text-sm font-semibold text-red-700">{flags}</p>}
      {expanded && (
        <>
      {lots.length > 0 && (
        <p className="mt-2 line-clamp-2 text-sm text-[#2c2c2a]">
          Lots {lots.slice(0, 12).join(', ')}
          {lots.length > 12 ? ` +${lots.length - 12} more` : ''}
        </p>
      )}
      {dates.length > 0 && (
        <p className="mt-1 text-sm text-[#2c2c2a]">
          {dates.length === jobs.length ? 'Booked' : `${dates.length} booked`}: {formatDate(dates[0])}
          {dates[dates.length - 1] !== dates[0] ? ` – ${formatDate(dates[dates.length - 1])}` : ''}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="min-h-[44px] flex-1 rounded-md border border-gray-300 px-3 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50"
        >
          {open ? 'Hide lots' : 'Show lots'}
        </button>
        <Link
          href={href}
          className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-md bg-gray-900 px-3 text-sm font-semibold text-white hover:bg-gray-800"
        >
          Open development
        </Link>
      </div>
      {open && <div className="mt-3 space-y-3">{jobs.map((j) => renderJob(j))}</div>}
        </>
      )}
    </div>
  )
}
