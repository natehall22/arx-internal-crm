'use client'

import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { EmptyState } from '@/components/ui/empty-state'
import { ListCard } from '@/components/ui/list'
import type { StatusTone } from '@/lib/status'
import ReviewRequestCard from './ReviewRequestCard'

export type OpsReviewRow = {
  jobId: string
  jobNumber: string | null
  customerName: string | null
  address: string | null
  completedAt: string | null
  repName: string | null
  ageDays: number | null
}

function ageBadge(days: number | null): { text: string; tone: StatusTone } | null {
  if (days == null) return null
  if (days >= 7) return { text: `${days}d waiting`, tone: 'danger' }
  if (days >= 3) return { text: `${days}d waiting`, tone: 'warning' }
  return { text: `${days}d`, tone: 'neutral' }
}

/** Said once at the top, not on every job. */
const NO_LINK = 'Add your Google review link in Settings first. An owner can add it under Settings, Company & features.'

export default function OpsReviewBackstopList({ rows }: { rows: OpsReviewRow[] }) {
  const [remaining, setRemaining] = useState(rows)
  const [noLink, setNoLink] = useState(false)
  const remove = (jobId: string) => setRemaining((r) => r.filter((x) => x.jobId !== jobId))

  if (remaining.length === 0) {
    return <EmptyState title="All caught up" body="Every finished job has a review request out." />
  }

  return (
    <div className="flex flex-col gap-4">
      {noLink && <p role="status" className="rounded-ui bg-amber-50 px-4 py-3 text-ui-base font-semibold text-ink">{NO_LINK}</p>}
      <ListCard>
        {remaining.map((row) => {
          const age = ageBadge(row.ageDays)
          return (
            <li key={row.jobId} className="p-4 sm:px-6">
              <div className="min-w-0 break-words text-ink">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-ui-base font-semibold">{row.customerName || 'Customer'}</p>
                  {age && <Badge tone={age.tone}>{age.text}</Badge>}
                </div>
                <p className="mt-0.5 text-ui-sm">
                  {row.jobNumber ? `Job ${row.jobNumber}` : ''}
                  {row.jobNumber && row.address ? ' · ' : ''}
                  {row.address || ''}
                </p>
                <p className="mt-0.5 text-ui-sm text-ink-muted">
                  Closer: {row.repName || 'Unassigned'}
                  {row.completedAt ? ` · Completed ${new Date(row.completedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}
                </p>
              </div>
              <div className="mt-3 empty:hidden">
                <ReviewRequestCard jobId={row.jobId} variant="compact" onSent={() => remove(row.jobId)} onNoLink={() => setNoLink(true)} />
              </div>
            </li>
          )
        })}
      </ListCard>
    </div>
  )
}
