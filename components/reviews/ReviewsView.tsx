'use client'

import { useRouter } from 'next/navigation'

import OpsReviewBackstopList, { type OpsReviewRow } from '@/components/reviews/OpsReviewBackstopList'
import { LoadFailed } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { StatTiles } from '@/components/ui/stat-tiles'

/** The Review requests screen (app/ops/reviews loads it; the harness draws it for the phone check). */
export default function ReviewsView({ rows, sentCount, clickedCount, failed = false }: { rows: OpsReviewRow[]; sentCount: number; clickedCount: number; /** A read failed: say so, never an empty list. */ failed?: boolean }) {
  const router = useRouter()
  const ctr = sentCount > 0 ? Math.round((clickedCount / sentCount) * 100) : 0

  return (
    <PageShell width="detail" className="gap-6 sm:gap-6">
      <PageHeader
        title="Review requests"
        subtitle="Finished jobs that have not had a Google review request yet."
        back={{ href: '/ops/dashboard', label: 'Ops dashboard' }}
        className="pb-0"
      />
      {failed ? <LoadFailed what="review requests" onRetry={() => router.refresh()} /> : <>
      <StatTiles
        compact
        tiles={[
          { label: 'Awaiting request', value: rows.length },
          { label: 'Sent', value: sentCount },
          { label: 'Clicked', value: clickedCount },
          { label: 'Click rate', value: `${ctr}%` },
        ]}
      />
      <OpsReviewBackstopList rows={rows} />
      </>}
    </PageShell>
  )
}
