'use client'

/**
 * Wall builder: one editable card per wall of the siding measure. It edits the same wall rows the screen below saves
 * (no second copy of the data) and every number comes from the one formula in lib/exterior-measure.ts.
 */
import { Button } from '@/components/ui/button'
import {
  STORY_OPTIONS,
  heightForStories,
  openingsFromTotals,
  openingsQuickEditable,
  openingsSummary,
  splitWallWidths,
  storiesForHeight,
  wallSource,
  wallSquares,
  type WallOpening,
  type WallSource,
} from '@/lib/siding-walls'

export type BuilderWall = {
  id?: string
  elevation_name: string
  wall_width_ft: number
  wall_height_ft: number
  gable_width_ft: number
  gable_height_ft: number
  waste_percent: number | null
  openings: WallOpening[]
  scan_source?: string | null
  lidar_ingested_at?: string | null
  hand_edited_at?: string | null
}

const SOURCE_LABEL: Record<WallSource, { text: string; cls: string }> = {
  lidar: { text: 'Lidar', cls: 'bg-emerald-100 text-emerald-900' },
  scan: { text: 'Scan', cls: 'bg-sky-100 text-sky-900' },
  typed: { text: 'Typed', cls: 'bg-gray-200 text-gray-900' },
}

const fmt = (v: number) => String(Math.round(v * 100) / 100)

function Num({ label, value, onChange, step = '0.1', id }: { label: string; value: number | null; onChange: (v: number) => void; step?: string; id: string }) {
  return (
    <label className="block" htmlFor={id}>
      <span className="text-sm font-medium text-gray-900">{label}</span>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        min="0"
        step={step}
        value={value ? value : ''}
        placeholder="0"
        onChange={(e) => onChange(Number(e.target.value) > 0 ? Number(e.target.value) : 0)}
        className="mt-1 min-h-[44px] w-full rounded-ui border border-gray-400 bg-white px-2 py-2 text-base text-gray-900 placeholder:text-gray-600 focus:border-brand-600 focus:outline-none focus:ring-1 focus:ring-brand-600"
      />
    </label>
  )
}

export default function WallBuilder({
  walls,
  reportWastePercent,
  storyHeightFt,
  totalSquares,
  scannedIds,
  onPatch,
  onAdd,
  onRemove,
  onSplit,
  onEditOpenings,
  onMakeFront,
}: {
  walls: BuilderWall[]
  reportWastePercent: number
  storyHeightFt: number
  totalSquares: number
  scannedIds: ReadonlySet<string>
  onPatch: (idx: number, patch: Partial<BuilderWall>) => void
  onAdd: () => void
  onRemove: (idx: number) => void
  onSplit: (idx: number) => void
  onEditOpenings: (idx: number) => void
  /** "Front" is the wall facing the street: swaps this wall's name with the current Front. */
  onMakeFront: (idx: number) => void
}) {
  return (
    <section className="rounded-ui border bg-white p-3 shadow-sm" aria-label="Wall builder" data-testid="wall-builder">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-gray-950">Walls</h2>
          <p className="text-sm text-gray-800">One row per wall. Change any number; the squares update.</p>{/* roofing-ok: siding squares */}
        </div>
        <Button type="button" onClick={onAdd}>
          + Add wall
        </Button>
      </div>

      <div className="space-y-3">
        {walls.map((w, idx) => {
          const key = w.id || `new-${idx}`
          const sq = wallSquares({ ...w, openings: w.openings }, reportWastePercent)
          const ops = openingsSummary(w.openings)
          const stories = storiesForHeight(w.wall_height_ft, storyHeightFt)
          const source = wallSource(w, !!w.id && scannedIds.has(w.id))
          const quick = openingsQuickEditable(w.openings)
          return (
            <div key={key} className="rounded-ui border border-gray-300 bg-gray-50 p-3" data-testid="wall-row">
              <div className="flex flex-wrap items-center gap-2">
                <label className="min-w-[140px] flex-1" htmlFor={`${key}-name`}>
                  <span className="sr-only">Wall name</span>
                  <input
                    id={`${key}-name`}
                    value={w.elevation_name}
                    onChange={(e) => onPatch(idx, { elevation_name: e.target.value })}
                    placeholder="Wall name"
                    className="min-h-[44px] w-full rounded-ui border border-gray-400 bg-white px-3 py-2 text-base font-semibold text-gray-950 placeholder:text-gray-600 focus:border-brand-600 focus:outline-none focus:ring-1 focus:ring-brand-600"
                  />
                </label>
                <span className={`rounded-full px-2.5 py-1 text-sm font-semibold ${SOURCE_LABEL[source].cls}`} data-testid="wall-source">{SOURCE_LABEL[source].text}</span>
                <span className="rounded-ui bg-white px-3 py-2 text-sm font-semibold text-gray-950 ring-1 ring-inset ring-gray-300" data-testid="wall-squares">{fmt(sq)} sq</span>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                <Num id={`${key}-w`} label="Width ft" value={w.wall_width_ft} onChange={(v) => onPatch(idx, { wall_width_ft: v })} />
                <Num id={`${key}-h`} label="Height ft" value={w.wall_height_ft} onChange={(v) => onPatch(idx, { wall_height_ft: v })} />
                <label className="block" htmlFor={`${key}-st`}>
                  <span className="text-sm font-medium text-gray-900">Stories</span>
                  <select
                    id={`${key}-st`}
                    value={stories ?? ''}
                    onChange={(e) => e.target.value && onPatch(idx, { wall_height_ft: heightForStories(Number(e.target.value), storyHeightFt) })}
                    className="mt-1 min-h-[44px] w-full rounded-ui border border-gray-400 bg-white px-2 py-2 text-base text-gray-900 placeholder:text-gray-600"
                  >
                    {stories === null && <option value="">Custom</option>}
                    {STORY_OPTIONS.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <Num id={`${key}-gb`} label="Gable base ft" value={w.gable_width_ft} onChange={(v) => onPatch(idx, { gable_width_ft: v })} />
                <Num id={`${key}-gh`} label="Gable height ft" value={w.gable_height_ft} onChange={(v) => onPatch(idx, { gable_height_ft: v })} />
                <div>
                  <span className="text-sm font-medium text-gray-900">Openings sq ft</span>
                  {quick ? (
                    <div className="mt-1">
                      <input
                        aria-label="Openings area (sq ft)"
                        type="number" inputMode="decimal" min="0" step="1" placeholder="sq ft"
                        value={ops.areaSqft ? ops.areaSqft : ''}
                        onChange={(e) => onPatch(idx, { openings: openingsFromTotals(ops.count || 1, Number(e.target.value)) })}
                        className="min-h-[44px] w-full rounded-ui border border-gray-400 bg-white px-2 py-2 text-base text-gray-900 placeholder:text-gray-600"
                      />
                      {ops.count > 0 && <span className="mt-0.5 block text-sm text-gray-800">{ops.count} opening{ops.count === 1 ? '' : 's'}</span>}
                    </div>
                  ) : (
                    <Button type="button" variant="secondary" className="mt-1 w-full" onClick={() => onEditOpenings(idx)}>
                      {ops.count} · {fmt(ops.areaSqft)} sf. Edit
                    </Button>
                  )}
                </div>
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" variant="secondary" onClick={() => onSplit(idx)}>Split in two</Button>
                <Button type="button" variant="secondary" onClick={() => onEditOpenings(idx)}>All details</Button>
                {w.elevation_name.trim().toLowerCase() !== 'front' && (
                  <Button type="button" variant="secondary" onClick={() => onMakeFront(idx)}>Faces the street</Button>
                )}
                {walls.length > 1 && (
                  <Button type="button" variant="danger" onClick={() => onRemove(idx)}>Remove</Button>
                )}
              </div>
            </div>
          )
        })}
      </div>

      <div className="mt-3 flex items-center justify-between rounded-ui bg-ink px-4 py-3 text-white">
        <span className="text-sm font-medium">Total siding (waste included)</span>{/* roofing-ok: siding total */}
        <span className="text-lg font-bold" data-testid="wall-total-squares">{fmt(totalSquares)} sq</span>
      </div>
    </section>
  )
}

export { splitWallWidths }
