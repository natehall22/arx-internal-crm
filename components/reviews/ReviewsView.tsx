import OpsReviewBackstopList, { type OpsReviewRow } from '@/components/reviews/OpsReviewBackstopList'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { StatTiles } from '@/components/ui/stat-tiles'

/** The Review requests screen (app/ops/reviews loads it; the harness draws it for the phone check). */
export default function ReviewsView({ rows, sentCount, clickedCount }: { rows: OpsReviewRow[]; sentCount: number; clickedCount: number }) {
  const ctr = sentCount > 0 ? Math.round((clickedCount / sentCount) * 100) : 0

  return (
    <PageShell width="detail" className="gap-6 sm:gap-6">
      <PageHeader
        title="Review requests"
        subtitle="Finished jobs that have not had a Google review request yet."
        back={{ href: '/ops/dashboard', label: 'Ops dashboard' }}
        className="pb-0"
      />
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
    </PageShell>
  )
}
