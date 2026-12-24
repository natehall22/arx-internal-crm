import Link from 'next/link'

import CheckupList from '@/components/checkups/CheckupList'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import type { ComponentProps } from 'react'

/** The whole Checkups page. Presentational: app/ops/checkups/page.tsx loads, the dev harness renders it with fixtures. */
export default function CheckupsView({ enabled, assigned, loadError, ...list }: { enabled: boolean; assigned: boolean; loadError: boolean } & Omit<ComponentProps<typeof CheckupList>, 'failed'>) {
  return (
    <PageShell>
      <PageHeader title="Checkups" subtitle="Inspections and check-in calls for customers after their install." className="pb-0" />
      {!enabled && (
        <p className="rounded-ui border border-surface-line bg-surface p-4 text-ui-base text-ink">
          Checkups are off. <Link href="/admin/s/jobs#checkups" className="font-semibold underline">Turn them on in Settings</Link>.
        </p>
      )}
      {enabled && !assigned && (
        <p className="rounded-ui border border-amber-600 bg-amber-50 p-4 text-ui-base text-ink">
          Nobody is assigned to checkups yet. <Link href="/admin/s/jobs#checkups" className="font-semibold underline">Pick a person in Settings</Link>.
        </p>
      )}
      {loadError && <p className="rounded-ui border border-red-700 bg-red-50 p-4 text-ui-base text-ink">Checkups couldn’t fully load. Refresh to try again.</p>}
      <CheckupList {...list} failed={loadError} />
    </PageShell>
  )
}
