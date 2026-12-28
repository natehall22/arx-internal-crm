'use client'

import { ChevronDown } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { developmentBoardHref } from '@/lib/development-board'
import { formatDate } from '@/lib/format'
import { isJobPastDue } from '@/lib/job-status'

/** "4 jobs · 4 lots": every job counted, lots counted by distinct lot number (a job with no lot number is one lot). */
export function developmentCountLabel(jobs: Array<{ id: string; development?: { lot: string | null } | null }>, words: { job: string; jobs: string } = { job: 'job', jobs: 'jobs' }): string {
  const lots = new Set(jobs.map((j) => (j.development?.lot ? `lot:${j.development.lot}` : `job:${j.id}`)))
  return `${jobs.length} ${jobs.length === 1 ? words.job : words.jobs} · ${lots.size} ${lots.size === 1 ? 'lot' : 'lots'}`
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
  canOpenBoard = false,
  words,
}: {
  /** The company's words for a job, lower case. */
  words?: { job: string; jobs: string }
  name: string
  builder: string | null
  customerId: string | null
  jobs: OpsBoardJob[]
  renderJob: (job: OpsBoardJob) => ReactNode
  /** A search or chip filter is active: show what matched without a tap. */
  forceOpen?: boolean
  /** The Developments page opens for this person (company has the property tools, person not limited to some categories). */
  canOpenBoard?: boolean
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
  const href = developmentBoardHref(customerId, name)
  return (
    <div className="look-card rounded-card border border-surface-line bg-surface p-4 shadow-card sm:px-5">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        aria-label={`${name}, ${developmentCountLabel(jobs, words)}. ${expanded ? 'Collapse' : 'Expand'}`}
        className="flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 text-left"
      >
        <span className="min-w-0 flex-1 basis-32">
          <span className="block break-words text-ui-base font-semibold text-ink">{name}</span>
          {builder && <span className="mt-1 block break-words text-ui-sm text-ink-muted">{builder}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="rounded-[8px] bg-inset px-2.5 py-1 text-ui-sm font-medium text-ink">{developmentCountLabel(jobs, words)}</span>
          <ChevronDown aria-hidden="true" className={`h-5 w-5 text-ink-muted transition-transform ${expanded ? 'rotate-180' : ''}`} strokeWidth={1.75} />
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
        <Button type="button" variant="secondary" onClick={() => setOpen(!open)} aria-expanded={open} className="flex-1 sm:flex-none">
          {open ? 'Hide lots' : 'Show lots'}
        </Button>
        {canOpenBoard ? (
          <Button asChild variant="ghost" className="flex-1 sm:flex-none">
            <Link href={href}>Open development</Link>
          </Button>
        ) : null}
      </div>
      {open && <div className="mt-3 space-y-3">{jobs.map((j) => renderJob(j))}</div>}
        </>
      )}
    </div>
  )
}
