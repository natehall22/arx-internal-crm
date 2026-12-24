'use client'

/**
 * Measure gutters — the screen. Same map and drawing engine as Measure yard (map-engine.ts); only runs, no areas.
 * A run is tapped (or aimed at the centre target + "Add point"), or typed when a side is hidden. Feet, corners and
 * downspouts are lib/gutter-measure.ts, the same functions the server saves with, so the screen and the save agree.
 *
 * Phone: the map takes what the bottom bar leaves (the bar is beside the map, never over it, so the centre target is the
 * middle of what you see); the run list is a sheet. 44 px taps, 16 px inputs, dark text on white.
 * Roof measuring code is never imported here (lib/__tests__/area-measure-roof-isolation.test.ts).
 */
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as React from 'react'

import { useCompactLayout, useDragHandles, useMeasureMap } from '@/components/area-measure/map-engine'
import { Button, Input } from '@/components/ui'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import {
  DOWNSPOUT_SPACING,
  GUTTER_LIMITS,
  GUTTER_SHAPE_TYPE,
  autoDownspouts,
  closeLoop,
  gutterSummary,
  gutterTotals,
  isLoop,
  runFeet,
  runSummary,
  type GutterRun,
  type GutterSettings,
} from '@/lib/gutter-measure'
import type { LatLngPoint } from '@/lib/polygon-region'

export type GutterMeasureClientProps = {
  address: string | null
  lat: number | null
  lng: number | null
  refs: { customerId: string | null; propertyId: string | null; opportunityId: string | null; leadId: string | null }
  forLabel: string | null
  canSave: boolean
  cannotSaveReason: string | null
  settings: GutterSettings
  /** Owners: every price book item that may be the gutter item. Others: only the chosen one (no price). */
  items: Array<{ id: string; name: string; price?: number }>
  canEditSettings: boolean
  /** The company prices by the roof, so the other choice is "With the roof". */
  roofWords: boolean
  /** The saved measurement to show and adjust. */
  initial?: { runs: GutterRun[]; cornersSet: number | null } | null
  backHref: string
  mapsApiKey?: string
}

const LINE_COLOR = '#ffcc00'
const SELECTED_COLOR = '#00e5ff'

let idCounter = 0
const newId = () => `g${Date.now().toString(36)}${(idCounter++).toString(36)}`

const stepBtn = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-xl font-bold text-ink disabled:border-gray-400 disabled:bg-gray-100'

export default function GutterMeasureClient(props: GutterMeasureClientProps) {
  const { refs, canSave, cannotSaveReason, canEditSettings, backHref, roofWords } = props
  const router = useRouter()
  const overlaysRef = React.useRef<any[]>([])

  const [addressText, setAddressText] = React.useState(props.address ?? '')
  const [runs, setRuns] = React.useState<GutterRun[]>(props.initial?.runs ?? [])
  const [cornersSet, setCornersSet] = React.useState<number | null>(props.initial?.cornersSet ?? null)
  /** Points of the run being drawn; null = not drawing. */
  const [draft, setDraft] = React.useState<LatLngPoint[] | null>(null)
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [typing, setTyping] = React.useState<string | null>(null)
  const [hint, setHint] = React.useState<string | null>(null)
  const [settings, setSettings] = React.useState(props.settings)
  const [spacingRaw, setSpacingRaw] = React.useState(String(props.settings.downspoutSpacingFt))
  const [settingsMsg, setSettingsMsg] = React.useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const busyRef = React.useRef(false)
  const [msg, setMsg] = React.useState<{ ok: boolean; text: string; chooseItem?: boolean } | null>(null)
  /** "Put on quote" was tapped: the two choices, with the draft quote each one updates. */
  const [choice, setChoice] = React.useState<{ feet: number; itemName: string; draft: { withOther: string | null; gutterOnly: string | null } } | null>(null)

  const sigOf = (r: GutterRun[], c: number | null) => JSON.stringify([r, c])
  const sig = sigOf(runs, cornersSet)
  const [savedSig, setSavedSig] = React.useState<string | null>(() => (props.initial ? sigOf(props.initial.runs, props.initial.cornersSet) : null))
  const unsaved = runs.length > 0 && sig !== savedSig
  const draftRef = React.useRef(draft)
  draftRef.current = draft

  const addPoint = (p: LatLngPoint) => {
    setHint(null)
    setMsg(null)
    setDraft((d) => (d && d.length < GUTTER_LIMITS.maxPoints ? [...d, p] : d))
  }

  const { mapDivRef, mapRef, mapReady, mapError, findAddress, propertyPoint } = useMeasureMap({
    lat: props.lat,
    lng: props.lng,
    address: addressText,
    initialPoints: runs.flatMap((r) => r.points),
    mapsApiKey: props.mapsApiKey,
    onTap: (p) => {
      // roofing-ok: gutter words only show with the gutterMeasure switch on
      if (!draftRef.current) return setHint('Press “Add a run” first, then tap along the gutter.')
      addPoint(p)
    },
    onAddressFound: () => setHint(null),
    onAddressNotFound: () => setHint('Could not find that address. Check it and try again.'),
  })

  const addAtTarget = () => {
    const c = mapRef.current?.getCenter?.()
    if (c) addPoint({ lat: c.lat(), lng: c.lng() })
  }

  /** A run with new points: its feet, and its downspouts unless the person set them. */
  const refit = (run: GutterRun, points: LatLngPoint[]): GutterRun => {
    const feet = runFeet(points)
    return { ...run, points, feet, downspouts: run.downspoutsSet ? run.downspouts : autoDownspouts(feet, settings.downspoutSpacingFt) }
  }
  const patchRun = (id: string, patch: Partial<GutterRun>) => {
    setMsg(null)
    setRuns((list) => list.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }

  function startRun() {
    setSelectedId(null)
    setTyping(null)
    setChoice(null)
    setSheetOpen(false)
    setMsg(null)
    setHint(null)
    setDraft([])
  }
  const draftFeet = draft && draft.length >= 2 ? runFeet(closeLoop(draft)) : 0
  function finishRun() {
    if (!draft || draftFeet < 1) return
    const points = closeLoop(draft)
    const feet = runFeet(points)
    setRuns((list) => [...list, { id: newId(), type: GUTTER_SHAPE_TYPE, points, typed: false, feet, downspouts: autoDownspouts(feet, settings.downspoutSpacingFt), downspoutsSet: false, note: null }])
    setDraft(null)
    setHint(null)
  }
  const typedFeet = Math.round(Number(typing))
  const typedOk = !!typing && typedFeet >= 1 && typedFeet <= GUTTER_LIMITS.maxTypedFeet
  function addTyped() {
    if (!typedOk) return
    setRuns((list) => [...list, { id: newId(), type: GUTTER_SHAPE_TYPE, points: [], typed: true, feet: typedFeet, downspouts: autoDownspouts(typedFeet, settings.downspoutSpacingFt), downspoutsSet: false, note: null }])
    setTyping(null)
    setMsg(null)
  }

  // ---- map drawing ----
  React.useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return
    const g = (window as any).google.maps
    overlaysRef.current.forEach((o) => o.setMap(null))
    overlaysRef.current = []
    const line = (path: LatLngPoint[], color: string, weight: number, onClick?: () => void) => {
      // A black casing under the colour keeps the line visible on a light driveway and on dark shingles.
      overlaysRef.current.push(new g.Polyline({ map, path, strokeColor: '#000000', strokeWeight: weight + 3, clickable: false, zIndex: 2 }))
      const o = new g.Polyline({ map, path, strokeColor: color, strokeWeight: weight, clickable: !!onClick, zIndex: 3 })
      if (onClick) o.addListener('click', onClick)
      overlaysRef.current.push(o)
    }
    for (const r of runs) if (!r.typed) line(r.points, r.id === selectedId ? SELECTED_COLOR : LINE_COLOR, r.id === selectedId ? 6 : 4, draft ? undefined : () => setSelectedId(r.id))
    if (draft && draft.length > 1) line(draft, SELECTED_COLOR, 5)
  }, [runs, draft, selectedId, mapReady, mapRef])

  const selected = runs.find((r) => r.id === selectedId && !r.typed) ?? null
  const loop = !!selected && isLoop(selected.points)
  useDragHandles({
    mapRef,
    mapReady,
    editKey: draft ? 'draft' : selected ? selected.id : null,
    // A closed loop's last point is its first: one handle moves both.
    points: draft ?? (selected ? (loop ? selected.points.slice(0, -1) : selected.points) : []),
    stroke: draft || selected ? '#111827' : null,
    onMove: (key, i, to) => {
      if (key === 'draft') return setDraft((d) => (d ? d.map((q, j) => (j === i ? to : q)) : d))
      setRuns((list) =>
        list.map((r) => {
          if (r.id !== key) return r
          const closed = isLoop(r.points)
          return refit(r, r.points.map((q, j) => (j === i || (closed && i === 0 && j === r.points.length - 1) ? to : q)))
        })
      )
    },
    // "To close a loop, end on the first point": tapping its handle puts a point exactly there.
    onTapPoint: (key, i) => {
      if (key === 'draft' && i === 0) setDraft((d) => (d && d.length >= 3 && !isLoop(d) ? [...d, d[0]] : d))
    },
  })

  React.useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || typeof map.setOptions !== 'function') return
    map.setOptions({ draggableCursor: draft ? 'crosshair' : null })
  }, [draft, mapReady, mapRef])

  React.useEffect(() => {
    if (!unsaved) return
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [unsaved])

  // The map owns the screen on a phone: the page behind must not scroll under a drawing finger.
  const compact = useCompactLayout()
  React.useEffect(() => {
    if (!compact) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [compact])

  const totals = gutterTotals(runs, cornersSet)

  // ---- save, then quote ----
  async function save(): Promise<boolean> {
    const c = mapRef.current?.getCenter?.()
    try {
      const res = await fetch('/api/gutter-measure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...refs,
          address: addressText.trim() || null,
          lat: propertyPoint.current ? propertyPoint.current.lat : c ? c.lat() : props.lat,
          lng: propertyPoint.current ? propertyPoint.current.lng : c ? c.lng() : props.lng,
          runs,
          corners: cornersSet,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setMsg({ ok: false, text: data.error || 'Could not save. Try again.' })
        return false
      }
      setSavedSig(sig)
      setMsg({ ok: true, text: 'Saved.' })
      return true
    } catch {
      setMsg({ ok: false, text: 'No connection. Nothing was saved. Try again.' })
      return false
    }
  }

  /** One save or lookup at a time (a double tap never saves twice). */
  async function once(work: () => Promise<unknown>) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await work()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const putOnQuote = () =>
    once(async () => {
      if (!refs.opportunityId) return
      // Someone who may not save can still quote what is already saved.
      if (unsaved && !(await save())) return
      try {
        const res = await fetch(`/api/gutter-measure/quote?opportunity_id=${encodeURIComponent(refs.opportunityId)}`, { cache: 'no-store' })
        const data = (await res.json().catch(() => ({}))) as {
          error?: string
          measurement?: { feet: number } | null
          item?: { name: string } | null
          draft?: { withOther: string | null; gutterOnly: string | null }
        }
        if (!res.ok || !data.draft) return setMsg({ ok: false, text: data.error || 'Could not open the quote. Try again.' })
        // roofing-ok: gutter words only show with the gutterMeasure switch on
        if (!data.measurement) return setMsg({ ok: false, text: 'No gutter measurement is saved for this deal yet.' })
        // roofing-ok: gutter words only show with the gutterMeasure switch on
        if (!data.item) return setMsg({ ok: false, chooseItem: true, text: canEditSettings ? 'No gutter price book item is chosen yet.' : 'No gutter price book item is chosen yet. Ask an owner to choose it.' })
        setMsg(null)
        setSheetOpen(false)
        setChoice({ feet: data.measurement.feet, itemName: data.item.name, draft: data.draft })
      } catch {
        setMsg({ ok: false, text: 'No connection. Try again.' })
      }
    })

  function openQuote(mode: 'only' | 'roof') {
    if (!choice || !refs.opportunityId) return
    const q = new URLSearchParams({ opportunity_id: refs.opportunityId, gutters: mode })
    const existing = mode === 'only' ? choice.draft.gutterOnly : choice.draft.withOther
    if (existing) q.set('proposal_id', existing)
    router.push(`/proposals/builder?${q.toString()}`)
  }

  async function saveSettings(patch: Partial<GutterSettings>) {
    setSettingsMsg(null)
    try {
      const res = await fetch('/api/gutter-measure/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })
      const data = (await res.json().catch(() => ({}))) as { error?: string; settings?: GutterSettings }
      if (!res.ok || !data.settings) return setSettingsMsg(data.error || 'Could not save')
      setSettings(data.settings)
      setSpacingRaw(String(data.settings.downspoutSpacingFt))
      setSettingsMsg('Saved for the whole company.')
      setMsg(null)
    } catch {
      setSettingsMsg('No connection. Try again.')
    }
  }

  const status = draft
    ? draft.length === 0
      // roofing-ok: gutter words only show with the gutterMeasure switch on
      ? 'Put the target on one end of the gutter and press “Add point”, or tap the map.'
      : draft.length === 1
        ? 'Now the next end or corner.'
        : `${draftFeet} ft so far. Add more points, or press Done.`
    : selected
      ? 'Drag the round points to fix this run.'
      : runs.length === 0
        // roofing-ok: gutter words only show with the gutterMeasure switch on
        ? 'Press “Add a run” and mark each side that gets gutters.'
        : 'Add the next run, or tap one to fix it.'

  const chosenItem = props.items.find((i) => i.id === settings.priceItemId)

  return (
    <div data-testid="gutter-workspace" className="flex flex-col overflow-hidden overscroll-contain bg-surface-subtle text-ink max-lg:fixed max-lg:inset-0 max-lg:z-50 lg:m-3 lg:h-[calc(100dvh-5rem)] lg:min-h-[520px] lg:rounded-ui lg:border lg:border-surface-line">
      <header className="flex shrink-0 items-center gap-2 border-b border-surface-line bg-surface px-2 pb-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] lg:gap-3 lg:px-3">
        <Link
          href={backHref}
          onClick={(e) => {
            if (!unsaved) return
            e.preventDefault()
            // roofing-ok: gutter words only show with the gutterMeasure switch on
            void confirmDialog({ title: 'Leave without saving these gutters?', confirmLabel: 'Leave', cancelLabel: 'Keep measuring' }).then((leave) => {
              if (leave) router.push(backHref)
            })
          }}
          className="inline-flex min-h-tap shrink-0 items-center px-2 text-ui-base font-semibold text-brand-800 underline"
        >
          Back
        </Link>
        <div className="min-w-0 max-lg:sr-only">
          {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
          <h1 className="text-ui-base font-semibold text-ink">Measure gutters</h1>
          {props.forLabel ? <p className="truncate text-ui-sm text-ink">For {props.forLabel}</p> : null}
        </div>
        <form
          className="flex min-w-0 flex-1 gap-2 lg:ml-auto lg:max-w-xl"
          onSubmit={(e) => {
            e.preventDefault()
            findAddress(addressText)
          }}
        >
          <Input aria-label="Address to show on the map" placeholder="Type an address" value={addressText} onChange={(e) => setAddressText(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={!mapReady}>
            Find
          </Button>
        </form>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="relative min-h-[140px] flex-1 bg-surface-subtle">
          {mapError ? (
            <div className="flex h-full items-center justify-center p-4 text-center text-ui-base text-ink">{mapError}. You can still type each length.</div>
          ) : (
            <div ref={mapDivRef} data-testid="yard-map" className="absolute inset-0" style={{ touchAction: 'none' }} />
          )}
          {draft && !mapError ? (
            <svg aria-hidden data-testid="gutter-target" className="pointer-events-none absolute left-1/2 top-1/2 h-12 w-12 -translate-x-1/2 -translate-y-1/2" viewBox="0 0 48 48" fill="none">
              <path d="M24 2v16M24 30v16M2 24h16M30 24h16" stroke="#000" strokeWidth="5" />
              <path d="M24 2v16M24 30v16M2 24h16M30 24h16" stroke="#fff" strokeWidth="2" />
              <circle cx="24" cy="24" r="2" fill="#fff" stroke="#000" />
            </svg>
          ) : null}
        </div>

        {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
        <aside aria-label="Gutter tools" className="relative flex shrink-0 flex-col border-t border-surface-line bg-surface lg:min-h-0 lg:w-[23rem] lg:border-l lg:border-t-0">
          <div className="flex shrink-0 flex-col gap-2 p-2 lg:p-3">
            <p className="text-ui-sm font-semibold text-ink lg:text-ui-base" role="status" data-testid="gutter-status">
              {hint ?? status}
            </p>
            {choice ? (
              <div className="flex flex-col gap-2" role="group" aria-label="Put on quote" data-testid="gutter-choice">
                <p className="text-ui-base font-semibold text-ink">
                  {choice.feet} ft of {choice.itemName}. What is this quote for?
                </p>
                {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
                <Button onClick={() => openQuote('only')}>Gutters only</Button>
                <Button variant="secondary" onClick={() => openQuote('roof')}>
                  {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
                  {roofWords ? 'With the roof' : 'With other work'}
                </Button>
                <button type="button" className="min-h-tap text-ui-base font-semibold text-brand-800 underline" onClick={() => setChoice(null)}>
                  Cancel
                </button>
              </div>
            ) : draft ? (
              <>
                <Button onClick={addAtTarget} disabled={!mapReady}>
                  Add point
                </Button>
                <div className="grid grid-cols-3 gap-1.5">
                  <Button variant="secondary" onClick={() => setDraft((d) => (d ? d.slice(0, -1) : d))} disabled={draft.length === 0}>
                    Undo point
                  </Button>
                  <Button variant="secondary" onClick={() => setDraft(null)}>
                    Cancel
                  </Button>
                  <Button variant="secondary" onClick={finishRun} disabled={draftFeet < 1}>
                    Done
                  </Button>
                </div>
              </>
            ) : typing !== null ? (
              <form
                className="flex items-end gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault()
                  addTyped()
                }}
              >
                <label className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-ui-sm font-semibold text-ink">Length in feet</span>
                  <Input autoFocus inputMode="numeric" value={typing} onChange={(e) => setTyping(e.target.value.replace(/[^\d]/g, '').slice(0, 4))} />
                </label>
                <Button type="submit" disabled={!typedOk}>
                  Add
                </Button>
                <Button type="button" variant="secondary" onClick={() => setTyping(null)}>
                  Cancel
                </Button>
              </form>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                <Button variant={runs.length === 0 ? 'primary' : 'secondary'} onClick={startRun}>
                  Add a run
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSelectedId(null)
                    setSheetOpen(false)
                    setTyping('')
                  }}
                >
                  Type a length
                </Button>
              </div>
            )}
          </div>

          {/* Runs and company numbers: a sheet above the bar on phones, the scrolling middle of the side panel on wide screens. */}
          <div
            data-testid="gutter-details"
            className={`${sheetOpen ? '' : 'max-lg:hidden'} flex flex-col gap-3 overflow-y-auto border-t border-surface-line bg-surface p-3 max-lg:absolute max-lg:inset-x-0 max-lg:bottom-full max-lg:max-h-[55dvh] max-lg:shadow-lg lg:min-h-0 lg:flex-1`}
          >
            {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
            {props.forLabel ? <p className="break-words text-ui-base font-semibold text-ink lg:hidden">Gutters for {props.forLabel}</p> : null}
            {runs.length === 0 ? <p className="text-ui-base text-ink">No runs yet.</p> : null}
            {runs.map((r, i) => (
              <section key={r.id} aria-label={`Run ${i + 1}`} data-testid="gutter-run" className={`flex flex-col gap-2 rounded-ui border p-2 ${r.id === selectedId ? 'border-brand-700 bg-brand-50' : 'border-surface-line'}`}>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={r.id === selectedId}
                    className="min-h-tap min-w-0 flex-1 text-left text-ui-base font-semibold text-ink"
                    onClick={() => {
                      if (draft) return
                      setSelectedId(r.id === selectedId ? null : r.id)
                      if (compact && !r.typed) setSheetOpen(false)
                    }}
                  >
                    Run {i + 1}: {runSummary(r)}
                  </button>
                  <Button
                    variant="secondary"
                    aria-label={`Delete run ${i + 1}`}
                    onClick={() => {
                      setMsg(null)
                      setRuns((list) => list.filter((x) => x.id !== r.id))
                      if (selectedId === r.id) setSelectedId(null)
                    }}
                  >
                    Delete
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 text-ui-base text-ink">Downspouts</span>
                  <button type="button" className={stepBtn} aria-label={`One less downspout on run ${i + 1}`} disabled={r.downspouts <= 0} onClick={() => patchRun(r.id, { downspouts: r.downspouts - 1, downspoutsSet: true })}>
                    −
                  </button>
                  <span className="w-8 text-center text-ui-base font-semibold text-ink" data-testid="gutter-downspouts">
                    {r.downspouts}
                  </span>
                  <button type="button" className={stepBtn} aria-label={`One more downspout on run ${i + 1}`} disabled={r.downspouts >= GUTTER_LIMITS.maxDownspouts} onClick={() => patchRun(r.id, { downspouts: r.downspouts + 1, downspoutsSet: true })}>
                    +
                  </button>
                </div>
                <Input aria-label={`Note for run ${i + 1}`} placeholder="Note for the crew (back left corner)" value={r.note ?? ''} maxLength={GUTTER_LIMITS.maxNote} onChange={(e) => patchRun(r.id, { note: e.target.value || null })} />
              </section>
            ))}

            {runs.length > 0 ? (
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 text-ui-base font-semibold text-ink">Corners</span>
                  <button type="button" className={stepBtn} aria-label="One less corner" disabled={totals.corners <= 0} onClick={() => setCornersSet(totals.corners - 1)}>
                    −
                  </button>
                  <span className="w-8 text-center text-ui-base font-semibold text-ink" data-testid="gutter-corners">
                    {totals.corners}
                  </span>
                  <button type="button" className={stepBtn} aria-label="One more corner" disabled={totals.corners >= GUTTER_LIMITS.maxCorners} onClick={() => setCornersSet(totals.corners + 1)}>
                    +
                  </button>
                </div>
                {cornersSet !== null ? (
                  <button type="button" className="min-h-tap text-left text-ui-base font-semibold text-brand-800 underline" onClick={() => setCornersSet(null)}>
                    Use the counted number ({totals.cornersCounted})
                  </button>
                ) : (
                  <p className="text-ui-sm text-ink">Counted from your runs. Add one where two runs meet.</p>
                )}
                <p className="text-ui-sm text-ink">Corners and downspouts are included in the per-foot price.</p>
              </div>
            ) : null}

            <div className="flex flex-col gap-2 border-t border-surface-line pt-3" data-testid="gutter-settings">
              <p className="text-ui-base font-semibold text-ink">Company numbers</p>
              {canEditSettings ? (
                <>
                  <label className="flex flex-col gap-1">
                    {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
                    <span className="text-ui-sm font-semibold text-ink">Gutter price book item (priced by the foot)</span>
                    <select className="min-h-tap w-full rounded-ui border border-surface-line bg-white px-2 text-base text-ink" value={chosenItem ? chosenItem.id : ''} onChange={(e) => void saveSettings({ priceItemId: e.target.value || null })}>
                      <option value="">None chosen</option>
                      {props.items.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.name}
                          {i.price ? ` ($${i.price.toFixed(2)} a foot)` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  {props.items.length === 0 ? <p className="text-ui-sm text-ink">Your price list has no item priced by the foot. Add one there first.</p> : null}
                  <form
                    className="flex items-end gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void saveSettings({ downspoutSpacingFt: Number(spacingRaw) })
                    }}
                  >
                    <label className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-ui-sm font-semibold text-ink">Feet per downspout</span>
                      <Input inputMode="numeric" value={spacingRaw} onChange={(e) => setSpacingRaw(e.target.value)} />
                    </label>
                    <Button type="submit" variant="secondary">
                      Save
                    </Button>
                  </form>
                  <p className="text-ui-sm text-ink">
                    Starting number {DOWNSPOUT_SPACING.default}. A new run gets one downspout for every {settings.downspoutSpacingFt} ft.
                  </p>
                </>
              ) : (
                <p className="text-ui-sm text-ink">
                  Quote item: {chosenItem ? chosenItem.name : 'none chosen'}. One downspout for every {settings.downspoutSpacingFt} ft. Only an owner can change these.
                </p>
              )}
              {settingsMsg ? (
                <p className="text-ui-base text-ink" role="status">
                  {settingsMsg}
                </p>
              ) : null}
            </div>
          </div>

          <div data-testid="gutter-save-bar" className="flex shrink-0 flex-col gap-2 border-t border-surface-line bg-surface p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:p-3">
            <p className="text-ui-lg font-bold text-ink" data-testid="gutter-total">
              {gutterSummary(totals)}
            </p>
            {msg ? (
              <p className={`text-ui-sm font-semibold ${msg.ok ? 'text-ink' : 'text-danger'}`} role="status" data-testid="gutter-msg">
                {msg.text}{' '}
                {msg.chooseItem && canEditSettings ? (
                  <button type="button" className="min-h-tap font-semibold text-brand-800 underline" onClick={() => setSheetOpen(true)}>
                    Choose it
                  </button>
                ) : null}
              </p>
            ) : !canSave && cannotSaveReason ? (
              <p className="text-ui-sm text-ink">{cannotSaveReason}</p>
            ) : !refs.opportunityId && runs.length > 0 ? (
              // roofing-ok: gutter words only show with the gutterMeasure switch on
              <p className="text-ui-sm text-ink">To put this on a quote, open Measure gutters from the deal.</p>
            ) : null}
            <div className="flex gap-1.5">
              <button type="button" aria-expanded={sheetOpen} onClick={() => setSheetOpen((v) => !v)} className="inline-flex min-h-tap shrink-0 items-center gap-1 rounded-ui border border-surface-line bg-surface px-2 text-ui-sm font-semibold text-ink lg:hidden">
                Runs ({runs.length}) <span aria-hidden>{sheetOpen ? '▼' : '▲'}</span>
              </button>
              <Button className="min-w-0 flex-1" variant={refs.opportunityId ? 'secondary' : 'primary'} onClick={() => void once(save)} disabled={!canSave || !unsaved || !!draft || busy}>
                {runs.length > 0 && !unsaved ? 'Saved' : 'Save'}
              </Button>
              {refs.opportunityId ? (
                <Button className="min-w-0 flex-[2]" onClick={() => void putOnQuote()} disabled={runs.length === 0 || !!draft || busy || (unsaved && !canSave)}>
                  Put on quote
                </Button>
              ) : null}
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}
