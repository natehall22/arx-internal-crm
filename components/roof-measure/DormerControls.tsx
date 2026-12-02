'use client'

import { DORMER_KIND_LABELS, type DormerKind } from '@/lib/roof-dormer'

/** "Add dormer" on a selected main face: one button, then a Gable / Shed choice. Phone-sized taps (44px). */
export function AddDormerButton({
  pickerOpen,
  onOpen,
  onPick,
}: {
  pickerOpen: boolean
  onOpen: () => void
  onPick: (kind: DormerKind) => void
}) {
  if (!pickerOpen) {
    return (
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onOpen() }}
        className="w-full min-h-[44px] rounded-ui border border-sky-500/60 bg-sky-800/40 px-2 py-2 text-sm font-semibold text-sky-100 hover:bg-sky-800/60"
      >
        Add dormer
      </button>
    )
  }
  return (
    <div className="rounded-ui border border-sky-500/60 bg-sky-900/30 p-2">
      {/* roofing-ok: roof measure tool only (roofMeasure switch) */}
      <p className="mb-2 text-sm text-sky-100">What kind of dormer? Then draw each of its roof faces on the map.</p>
      <div className="flex gap-2">
        {(['gable', 'shed'] as DormerKind[]).map((kind) => (
          <button
            key={kind}
            type="button"
            onClick={(e) => { e.stopPropagation(); onPick(kind) }}
            className="min-h-[44px] flex-1 rounded-ui bg-sky-700 px-2 text-sm font-semibold text-white hover:bg-sky-600"
          >
            {DORMER_KIND_LABELS[kind]}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Shown while a dormer is being drawn: add another roof face, or finish. */
export function DormerDraftBanner({ kind, onAddFace, onDone }: { kind: DormerKind; onAddFace: () => void; onDone: () => void }) {
  return (
    <div className="mb-3 rounded-ui border border-sky-500/60 bg-sky-900/30 p-3" data-testid="dormer-banner">
      <p className="text-sm font-semibold text-sky-100">Drawing a {DORMER_KIND_LABELS[kind].toLowerCase()}</p>
      {/* roofing-ok: roof measure tool only (roofMeasure switch) */}
      <p className="mt-1 text-sm text-sky-100">Draw each roof face of the dormer on the map. Tap Add another face for each one, then Done.</p>
      <div className="mt-2 flex gap-2">
        <button type="button" onClick={onAddFace} className="min-h-[44px] flex-1 rounded-ui bg-sky-700 px-2 text-sm font-semibold text-white hover:bg-sky-600">
          Add another face
        </button>
        <button type="button" onClick={onDone} className="min-h-[44px] flex-1 rounded-ui bg-teal-700 px-2 text-sm font-semibold text-white hover:bg-teal-600">
          Done
        </button>
      </div>
    </div>
  )
}
