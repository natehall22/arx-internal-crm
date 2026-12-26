import * as React from 'react'
import { splitMeasureNotes, type MeasureNoteLine } from '@/lib/roof-second-look'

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

function NoteLine({ note }: { note: MeasureNoteLine }) {
  return (
    <li>
      {note.words}
      {note.pairs ? (
        <ul className="mt-1 pl-3 font-normal">
          {note.pairs.map((pair, i) => (
            <li key={i}>{pair}</li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}

function Chevron({ className }: { className: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.5" className={`h-4 w-4 ${className}`}>
      <path d="M5 8l5 5 5-5" />
    </svg>
  )
}

/** The measuring notes: the ones that matter most open, the rest behind "N more" (none is dropped). */
export function MeasureNotes({ notes, shownAbove = null }: { notes: string[] | null | undefined; shownAbove?: string | null }) {
  const { open, rest } = splitMeasureNotes(notes ?? [], shownAbove)
  if (open.length === 0 && rest.length === 0) return null
  return (
    <div data-testid="measure-notes" className="rounded-ui border border-gray-300 bg-white text-ink">
      {open.length > 0 ? (
        <ul data-testid="measure-notes-open" className="space-y-2 p-3 text-sm font-semibold">
          {open.map((note, i) => (
            <NoteLine key={i} note={note} />
          ))}
        </ul>
      ) : null}
      {rest.length > 0 ? (
        <details className="group p-2">
          <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-center gap-2 rounded-ui border border-gray-400 bg-gray-100 px-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">{rest.length} more</span>
            <span className="hidden group-open:inline">Show less</span>
            <Chevron className="group-open:rotate-180" />
          </summary>
          <ul className="space-y-2 px-1 pt-3 text-sm">
            {rest.map((note, i) => (
              <NoteLine key={i} note={note} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  )
}
