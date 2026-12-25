import * as React from 'react'
import { measureNoteWords, splitMeasureNotes } from '@/lib/roof-second-look'

// Staff-only measure-tool and quote-builder advice (never a customer page or PDF). Light cards with ink text: they sit on
// the tool's dark sidebar and on white sheets alike.

/** Quote builder: selling well over what was measured. */
export function SoldOverCheck({ check }: { check: { measured: number; sold: number; percent: number } | null }) {
  if (!check) return null
  return (
    <div role="status" data-testid="sold-over-check" className="mb-3 rounded-ui border-2 border-amber-500 bg-amber-50 p-3 text-ink">
      {/* roofing-ok: shown only in the roofing profile's squares-pricing flow */}
      <p className="text-base font-bold">Did you miss part of the roof?</p>
      {/* roofing-ok: same flow */}
      <p className="mt-1 text-sm font-normal">
        Measured {check.measured.toFixed(1)} sq. Quoting {check.sold.toFixed(1)} sq ({check.percent}% waste).
      </p>
    </div>
  )
}

/** The measuring notes: the ones that matter most open, the rest behind "N more" (none is dropped). */
export function MeasureNotes({ notes, shownAbove = null }: { notes: string[] | null | undefined; shownAbove?: string | null }) {
  const { open, rest } = splitMeasureNotes(notes ?? [], shownAbove)
  if (open.length === 0) return null
  return (
    <div data-testid="measure-notes" className="rounded-ui border border-gray-300 bg-white text-ink">
      <ul data-testid="measure-notes-open" className="space-y-2 p-3 text-sm font-semibold">
        {open.map((note, i) => (
          <li key={i}>{measureNoteWords(note)}</li>
        ))}
      </ul>
      {rest.length > 0 ? (
        <details className="border-t border-gray-300">
          <summary className="flex min-h-[44px] cursor-pointer items-center px-3 text-sm font-medium">{rest.length} more</summary>
          <ul className="space-y-2 px-3 pb-3 text-sm">
            {rest.map((note, i) => (
              <li key={i}>{measureNoteWords(note)}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  )
}
