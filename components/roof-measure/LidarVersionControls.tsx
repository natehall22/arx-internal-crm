'use client'

import * as React from 'react'

/** Set by the server layout (isSuperAdmin): only owners load or see the company's Load roof version card. */
const RoofMeasureOwnerContext = React.createContext(false)
export function RoofMeasureOwnerProvider({ isOwner, children }: { isOwner: boolean; children: React.ReactNode }) {
  return <RoofMeasureOwnerContext.Provider value={isOwner}>{children}</RoofMeasureOwnerContext.Provider>
}
export const useRoofMeasureOwner = () => React.useContext(RoofMeasureOwnerContext)

/** What the last Load roof came back with: which lidar version ran. */
export type LidarLoadInfo = { version: 'v1' | 'v2' | null }

/** From a detect-roof response. Null when the load was not a lidar load. */
export function lidarLoadInfoFrom(data: { detection_mode?: unknown; lidar_version?: unknown }): LidarLoadInfo | null {
  if (data.detection_mode !== 'lidar') return null
  return { version: data.lidar_version === 'v2' ? 'v2' : data.lidar_version === 'v1' ? 'v1' : null }
}

/** Flat / low-slope lidar planes still waiting as drafts (flat sq ft): lidar footprint that is not a section yet. */
export function pendingLowSlopeSqft(drafts: { status?: string; low_slope?: boolean; estimated_sq_ft?: number }[]): number {
  return drafts.reduce((a, d) => a + (d.status === 'pending' && d.low_slope && typeof d.estimated_sq_ft === 'number' && d.estimated_sq_ft > 0 ? d.estimated_sq_ft : 0), 0)
}

/**
 * "Use old Load roof" REPLACES what is on the map: ask first when there is anything to lose, then clear every section,
 * line and lidar edge, then load with v1. Returns false when the person said no (nothing changed).
 */
export async function replaceWithOldLoad(steps: { hasWork: boolean; confirm: () => Promise<boolean>; clear: () => void; load: () => Promise<unknown> | unknown }): Promise<boolean> {
  if (steps.hasWork && !(await steps.confirm())) return false
  steps.clear()
  await steps.load()
  return true
}

/**
 * Under the Load roof button: the "part of this house may be newer than the survey" note (the coverage rule on lidar
 * sections, recomputed as sections change, so it clears once the addition is drawn), and after a v2 load the one-tap
 * backup "Use old Load roof". Any rep can use it; it replaces this one load only.
 */
export function LidarLoadBanner({ info, additionNote, busy, onUseOld }: { info: LidarLoadInfo | null; additionNote: string | null; busy: boolean; onUseOld: () => void }) {
  if (!info && !additionNote) return null
  return (
    <div className="mb-2 flex flex-col gap-2" data-testid="lidar-load-banner">
      {additionNote ? (
        <p role="status" className="rounded-ui border border-amber-400/70 bg-amber-900/40 px-2 py-2 text-sm font-medium text-amber-50">
          {additionNote}
        </p>
      ) : null}
      {info?.version === 'v2' ? (
        <button
          type="button"
          onClick={onUseOld}
          disabled={busy}
          className="w-full min-h-[44px] rounded-ui border border-gray-500 bg-gray-800 px-3 py-2 text-sm font-medium text-gray-100 hover:bg-gray-700 disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300"
        >
          {/* roofing-ok: roof measure tool only (roofMeasure switch) */}
          Not right? Use old Load roof
        </button>
      ) : null}
    </div>
  )
}

/** Owners only (rendered and fetched only for a super admin; the route refuses anyone else): the company's Load roof version. */
export function LidarVersionOwnerCard() {
  const isOwner = useRoofMeasureOwner()
  return isOwner ? <OwnerCard /> : null
}

function OwnerCard() {
  const [state, setState] = React.useState<{ lidarV2: boolean; killSwitchOff: boolean } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [msg, setMsg] = React.useState<string | null>(null)
  React.useEffect(() => {
    let live = true
    void fetch('/api/admin/roof-measure', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { lidarV2?: boolean; killSwitchOff?: boolean } | null) => {
        if (live && d && typeof d.lidarV2 === 'boolean') setState({ lidarV2: d.lidarV2, killSwitchOff: d.killSwitchOff === true })
      })
      .catch(() => undefined)
    return () => { live = false }
  }, [])
  if (!state) return null

  async function choose(lidarV2: boolean) {
    if (busy) return
    setBusy(true)
    setMsg(null)
    const res = await fetch('/api/admin/roof-measure', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lidarV2 }) }).catch(() => null)
    setBusy(false)
    if (res?.ok) {
      setState((s) => (s ? { ...s, lidarV2 } : s))
      setMsg('Saved')
    } else {
      setMsg('Couldn’t save')
    }
  }

  return (
    <div className="mb-3 rounded-ui border border-gray-600 bg-gray-800/80 p-3" data-testid="lidar-version-owner">
      {/* roofing-ok: roof measure tool only (roofMeasure switch) */}
      <p className="text-sm font-semibold text-gray-100">Load roof version (owners)</p>
      <p className="mt-1 text-sm text-gray-200">
        {state.killSwitchOff
          ? 'The new version is switched off on the server right now: everyone gets the old one.'
          : state.lidarV2
            ? 'Everyone in your company gets the new Load roof. Reps can still tap “Use old Load roof” on any load.' // roofing-ok: roof measure tool only (roofMeasure switch)
            : 'Your company is on the old Load roof.'} {/* roofing-ok: roof measure tool only (roofMeasure switch) */}
      </p>
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => void choose(!state.lidarV2)}
          disabled={busy}
          className="min-h-[44px] flex-1 rounded-ui bg-sky-700 px-2 text-sm font-semibold text-white hover:bg-sky-600 disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300"
        >
          {busy ? 'Saving…' : state.lidarV2 ? 'Go back to the old version' : 'Use the new version'}
        </button>
        {msg ? <span role="status" className="text-sm text-gray-100">{msg}</span> : null}
      </div>
    </div>
  )
}
