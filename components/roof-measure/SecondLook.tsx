import * as React from 'react'
import { splitMeasureNotes } from '@/lib/roof-second-look'

// Staff-only measure-tool and quote-builder advice (never a customer page or PDF). Light cards with ink text: they sit on
// the tool's dark sidebar and on white sheets alike.

/** "You drew 22.4. Laser scan says 28.4." Shown only when `scanShortfall` says so. */
export function ScanCheck({ check }: { check: { drawn: number; scan: number } | null }) {
  if (!check) return null
  return (
    <div role="status" data-testid="scan-check" className="rounded-ui border-2 border-amber-500 bg-amber-50 p-3 text-ink">
      <p className="text-base font-semibold">
        You drew {check.drawn.toFixed(1)} sq. Laser scan says {check.scan.toFixed(1)} sq.
      </p>
      <p className="mt-1 text-sm">Check for a missed section. Don&apos;t copy the scan number: it is only a rough check.</p>
    </div>
  )
}

/** Quote builder: selling well over what was measured. */
export function SoldOverCheck({ check }: { check: { measured: number; sold: number; percent: number } | null }) {
  if (!check) return null
  return (
    <div role="status" data-testid="sold-over-check" className="mb-3 rounded-ui border-2 border-amber-500 bg-amber-50 p-3 text-ink">
      <p className="text-base font-semibold">
        {/* roofing-ok: shown only in the roofing profile's squares-pricing flow */}
        Is part of the roof not measured?
      </p>
      <p className="mt-1 text-sm">
        Selling {check.sold.toFixed(1)} sq on {check.measured.toFixed(1)} sq measured ({check.percent}% over).
      </p>
    </div>
  )
}

/** The measuring notes: one that puts the squares in doubt in the open, the rest folded. */
export function MeasureNotes({ notes, quiet = false }: { notes: string[] | null | undefined; quiet?: boolean }) {
  if (!notes || notes.length === 0) return null
  const { headline, rest } = splitMeasureNotes(notes, quiet)
  return (
    <div data-testid="measure-notes" className="rounded-ui border border-gray-300 bg-white text-ink">
      {headline ? (
        <p data-testid="measure-note-headline" className="p-3 text-sm font-semibold">{headline}</p>
      ) : null}
      {rest.length > 0 ? (
        <details className={headline ? 'border-t border-gray-300' : undefined}>
          <summary className="flex min-h-[44px] cursor-pointer items-center px-3 text-sm font-medium">
            {headline ? 'More notes' : 'Notes'} ({rest.length})
          </summary>
          <ul className="space-y-1 px-3 pb-3 text-sm">
            {rest.map((note, i) => (
              <li key={i}>• {note}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  )
}
