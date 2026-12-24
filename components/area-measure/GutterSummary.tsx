import Link from 'next/link'

import { gutterSummary, type GutterMeasurement } from '@/lib/gutter-measure'
import { formatDate } from '@/lib/format'

/** "Gutters: 159 ft, 4 corners, 4 downspouts, saved Dec 24" with the button that opens the screen. */
export default function GutterSummary({ latest, href, canMeasure, label }: { latest: GutterMeasurement | null; href: string; canMeasure: boolean; /** Which deal, when a customer has several. */ label?: string | null }) {
  if (!latest && !canMeasure) return null
  return (
    <div className="flex flex-col items-start gap-1.5" data-testid="gutter-summary">
      {label ? <p className="break-words text-ui-base font-semibold text-ink">{label}</p> : null}
      {latest ? (
        <p className="text-ui-base text-ink">
          Gutters: {gutterSummary(latest.totals)}, saved {formatDate(latest.savedAt)}
        </p>
      ) : null}
      <Link href={href} className="inline-flex min-h-tap items-center justify-center rounded-ui border border-surface-line bg-surface px-4 text-ui-base font-semibold text-ink">
        {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
        {canMeasure ? 'Measure gutters' : 'View gutters'}
      </Link>
    </div>
  )
}
