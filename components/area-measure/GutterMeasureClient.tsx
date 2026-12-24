'use client'

/**
 * Measure gutters — the screen. Same map and drawing engine as Measure yard (map-engine.ts); only runs, no areas.
 * It opens ready to draw, and a tap on the map starts the next run; a run is tapped (or aimed at the centre target + "Add
 * point"), or typed when a side is hidden. While drawing, a phone shows only the map, the feet and one row of buttons. Feet, corners and
 * downspouts are lib/gutter-measure.ts, the same functions the server saves with, so the screen and the save agree.
 *
 * Phone: the map takes what the bottom bar leaves (the bar is beside the map, never over it, so the centre target is the
 * middle of what you see); the run list is a sheet. With a mouse there is no target: you click. 44 px taps, 16 px inputs, dark text on white.
 * Roof measuring code is never imported here (lib/__tests__/area-measure-roof-isolation.test.ts).
 */
import { Trash2 } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as React from 'react'

import { addRunLabel, middleOf } from '@/components/area-measure/gutter-map-label'
import { ADDRESS_NOT_EXACT, useCompactLayout, useDragHandles, useMeasureMap } from '@/components/area-measure/map-engine'
import { Button, Input } from '@/components/ui'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import {
  GUTTER_LIMITS,
  GUTTER_SHAPE_TYPE,
  LOOP_SNAP_FEET,
  autoDownspouts,
  closeLoop,
  gutterSummary,
  gutterTotals,
  isLoop,
  runFeet,
  runLabel,
  type GutterRun,
  type GutterSettings,
} from '@/lib/gutter-measure'
import { pathLengthFeet } from '@/lib/area-measure'
import type { LatLngPoint } from '@/lib/polygon-region'

export type GutterMeasureClientProps = {
  address: string | null
  lat: number | null
  lng: number | null
  refs: { customerId: string | null; propertyId: string | null; opportunityId: string | null; leadId: string | null }
  forLabel: string | null
  /** May open sales documents. Field roles measure and save but are never offered a quote. */
  canQuote: boolean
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

/** A mouse places points itself: no centre target, no "Add point". */
function useMousePointer(): boolean {
  const [mouse, setMouse] = React.useState(false)
  React.useEffect(() => {
    const q = window.matchMedia?.('(hover: hover) and (pointer: fine)')
    if (!q) return
    const on = () => setMouse(q.matches)
    on()
    q.addEventListener?.('change', on)
    return () => q.removeEventListener?.('change', on)
  }, [])
  return mouse
}

/** A draft quote the measurement would update, named before it is touched. */
type DraftQuote = { id: string; number: string | null; total: number }
type Choice = { feet: number; itemName: string; draft: { withOther: DraftQuote | null; gutterOnly: DraftQuote | null } }
const draftName = (d: DraftQuote) => `Update ${d.number ?? 'draft quote'}, ${d.total.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}`

const linkBtn = 'min-h-tap text-ui-base font-semibold text-brand-800 underline'

const stepBtn = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-xl font-bold text-ink disabled:border-gray-400 disabled:bg-gray-100'

export default function GutterMeasureClient(props: GutterMeasureClientProps) {
  const { refs, canQuote, canSave, cannotSaveReason, canEditSettings, backHref, roofWords } = props
  const router = useRouter()
  const overlaysRef = React.useRef<any[]>([])

  const [addressText, setAddressText] = React.useState(props.address ?? '')
  const [runs, setRuns] = React.useState<GutterRun[]>(props.initial?.runs ?? [])
  const [cornersSet, setCornersSet] = React.useState<number | null>(props.initial?.cornersSet ?? null)
  /** Points of the run being drawn; null = not drawing. With nothing saved yet the screen opens ready to draw. */
  const [draft, setDraft] = React.useState<LatLngPoint[] | null>(() => (canSave && !props.initial?.runs.length ? [] : null))
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [typing, setTyping] = React.useState<string | null>(null)
  const [typingWhere, setTypingWhere] = React.useState('')
  /** The run just deleted, until the next action. */
  const [deleted, setDeleted] = React.useState<{ run: GutterRun; index: number } | null>(null)
  const [noteOpen, setNoteOpen] = React.useState<string | null>(null)
  const [companyOpen, setCompanyOpen] = React.useState(false)
  const [wantPicker, setWantPicker] = React.useState(false)
  const pickerRef = React.useRef<HTMLSelectElement>(null)
  /** Phones: the header shows who this is for; tapping it opens the address search. */
  const [searching, setSearching] = React.useState(false)
  const mouse = useMousePointer()
  const [hint, setHint] = React.useState<string | null>(null)
  const [settings, setSettings] = React.useState(props.settings)
  const [spacingRaw, setSpacingRaw] = React.useState(String(props.settings.downspoutSpacingFt))
  const [settingsMsg, setSettingsMsg] = React.useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const busyRef = React.useRef(false)
  const [msg, setMsg] = React.useState<{ ok: boolean; text: string; chooseItem?: boolean } | null>(null)
  /** "Put on quote" was tapped: the two choices, with the draft quote each one updates. */
  const [choice, setChoice] = React.useState<Choice | null>(null)

  const sigOf = (r: GutterRun[], c: number | null) => JSON.stringify([r, c])
  const sig = sigOf(runs, cornersSet)
  const [savedSig, setSavedSig] = React.useState<string | null>(() => (props.initial ? sigOf(props.initial.runs, props.initial.cornersSet) : null))
  const unsaved = runs.length > 0 && sig !== savedSig
  /** Leaving now would lose something: unsaved runs, or points of the run being drawn. */
  const atRisk = unsaved || !!draft?.length
  const quoting = !!refs.opportunityId && canQuote
  const draftRef = React.useRef(draft)
  draftRef.current = draft

  /** A new action: the last message and the last delete's Undo are done with. */
  const clearNotes = () => {
    setHint(null)
    setMsg(null)
    setDeleted(null)
  }
  const addPoint = (p: LatLngPoint) => {
    clearNotes()
    // Aiming at the first point again closes the loop and finishes the run.
    const d = draftRef.current
    if (d && d.length >= 3 && pathLengthFeet([p, d[0]]) <= LOOP_SNAP_FEET) return finishRun([...d, d[0]])
    setDraft((d) => (d && d.length < GUTTER_LIMITS.maxPoints ? [...d, p] : d))
  }

  const { mapDivRef, mapRef, mapReady, mapError, findAddress, pointToSave } = useMeasureMap({
    lat: props.lat,
    lng: props.lng,
    address: addressText,
    initialPoints: runs.flatMap((r) => r.points),
    mapsApiKey: props.mapsApiKey,
    keepGround: true,
    onTap: (p) => {
      if (typing !== null || choice) return
      if (sheetOpen && compact) return setSheetOpen(false)
      if (draftRef.current) return addPoint(p)
      // A finished run is selected: the first tap on empty map only lets go of it.
      if (selectedId) return setSelectedId(null)
      startRun([p])
    },
    onAddressFound: () => setHint(null),
    onAddressNotExact: () => setHint(ADDRESS_NOT_EXACT),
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
    clearNotes()
    setRuns((list) => list.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }

  function startRun(points: LatLngPoint[] = []) {
    setSelectedId(null)
    setTyping(null)
    setChoice(null)
    setSheetOpen(false)
    clearNotes()
    draftRef.current = points
    setDraft(points)
  }
  /** One point back. With none left the same button reads Cancel and ends the run; with no runs yet, this is the opening screen. */
  const undoPoint = () => setDraft((d) => (!d?.length ? null : d.slice(0, -1)))
  const draftFeet = draft && draft.length >= 2 ? runFeet(closeLoop(draft)) : 0
  function finishRun(drawn: LatLngPoint[] | null = draftRef.current) {
    if (!drawn) return
    const points = closeLoop(drawn)
    const feet = runFeet(points)
    if (feet < 1) return
    draftRef.current = null
    setRuns((list) => [...list, { id: newId(), type: GUTTER_SHAPE_TYPE, points, typed: false, feet, downspouts: autoDownspouts(feet, settings.downspoutSpacingFt), downspoutsSet: false, note: null }])
    setDraft(null)
    clearNotes()
  }
  const typedFeet = Math.round(Number(typing))
  const typedOk = !!typing && typedFeet >= 1 && typedFeet <= GUTTER_LIMITS.maxTypedFeet
  function openTyping() {
    setDraft(null)
    setSelectedId(null)
    setSheetOpen(false)
    setTypingWhere('')
    setTyping('')
  }
  function addTyped() {
    if (!typedOk) return
    setRuns((list) => [...list, { id: newId(), type: GUTTER_SHAPE_TYPE, points: [], typed: true, feet: typedFeet, downspouts: autoDownspouts(typedFeet, settings.downspoutSpacingFt), downspoutsSet: false, note: typingWhere.trim() || null }])
    setTyping(null)
    clearNotes()
  }
  function deleteRun(run: GutterRun, index: number) {
    clearNotes()
    setRuns((list) => list.filter((x) => x.id !== run.id))
    if (selectedId === run.id) setSelectedId(null)
    setDeleted({ run, index })
  }
  function undoDelete() {
    if (!deleted) return
    setRuns((list) => [...list.slice(0, deleted.index), deleted.run, ...list.slice(deleted.index)])
    setDeleted(null)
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
      overlaysRef.current.push(new g.Polyline({ map, path, strokeColor: color, strokeWeight: weight, clickable: false, zIndex: 3 }))
      if (!onClick) return
      // A finger needs more than a 4 px line: an unseen 24 px one on top takes the tap.
      const hit = new g.Polyline({ map, path, strokeColor: '#ffffff', strokeOpacity: 0.01, strokeWeight: 24, clickable: true, zIndex: 5 })
      hit.addListener('click', onClick)
      overlaysRef.current.push(hit)
    }
    const middle = middleOf(runs)
    runs.forEach((r, i) => {
      if (r.typed) return
      const select = draft
        ? undefined
        : () => {
            setDeleted(null)
            setSelectedId(r.id)
          }
      line(r.points, r.id === selectedId ? SELECTED_COLOR : LINE_COLOR, r.id === selectedId ? 6 : 4, select)
      // The selected run's feet are in the status line: its label would sit on the line while a ring is dragged.
      if (r.id !== selectedId) overlaysRef.current.push(addRunLabel(g, map, r, i + 1, middle, select))
    })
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
    handle: 'ring',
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
    // Tapping the first point closes the loop and finishes the run; the rings can still fix it.
    onTapPoint: (key, i) => {
      const d = draftRef.current
      if (key === 'draft' && i === 0 && d && d.length >= 3) finishRun([...d, d[0]])
    },
  })

  React.useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || typeof map.setOptions !== 'function') return
    map.setOptions({ draggableCursor: draft ? 'crosshair' : null })
  }, [draft, mapReady, mapRef])

  React.useEffect(() => {
    if (!atRisk) return
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [atRisk])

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
    try {
      const res = await fetch('/api/gutter-measure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...refs,
          address: addressText.trim() || null,
          ...pointToSave(runs.flatMap((x) => x.points)),
          runs,
          corners: cornersSet,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string; measurement?: { runs?: GutterRun[]; totals?: { cornersSet: number | null } } }
      if (!res.ok) {
        setMsg({ ok: false, text: data.error || 'Could not save. Try again.' })
        return false
      }
      // The server measured every run again from its points: what was saved is what the screen now shows.
      const saved = data.measurement
      if (saved?.runs && saved.totals) {
        const { runs: theirs } = saved
        const corners = saved.totals.cornersSet
        setRuns((now) => (now === runs ? theirs : now))
        setCornersSet((now) => (now === cornersSet ? corners : now))
        setSavedSig(sigOf(theirs, corners))
      } else setSavedSig(sig)
      setMsg(null)
      setDeleted(null)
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
          draft?: Choice['draft']
        }
        if (!res.ok || !data.draft) return setMsg({ ok: false, text: data.error || 'Could not open the quote. Try again.' })
        // roofing-ok: gutter words only show with the gutterMeasure switch on
        if (!data.measurement) return setMsg({ ok: false, text: 'No gutter measurement is saved for this deal yet.' })
        // roofing-ok: gutter words only show with the gutterMeasure switch on
        if (!data.item) return setMsg({ ok: false, chooseItem: true, text: canEditSettings ? 'Pick your gutter item from the price list first.' : 'An owner needs to pick the gutter item from the price list first.' })
        setMsg(null)
        setSheetOpen(false)
        setChoice({ feet: data.measurement.feet, itemName: data.item.name, draft: data.draft })
      } catch {
        setMsg({ ok: false, text: 'No connection. Try again.' })
      }
    })

  function openQuote(mode: 'only' | 'roof', fresh = false) {
    if (!choice || !refs.opportunityId) return
    const q = new URLSearchParams({ opportunity_id: refs.opportunityId, gutters: mode })
    const existing = mode === 'only' ? choice.draft.gutterOnly : choice.draft.withOther
    if (existing && !fresh) q.set('proposal_id', existing.id)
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

  const Tap = mouse ? 'Click' : 'Tap'
  /** While drawing: the feet once there are two points (and the total beside other runs), else what to do. */
  const drawn = draft?.length ?? 0
  const feetLine = drawn >= 2 ? `${draftFeet} ft${runs.length > 0 ? `, ${(gutterTotals(runs, cornersSet).feet + draftFeet).toLocaleString('en-US')} ft total` : ''}` : null
  const status = draft
    ? drawn === 0
      // roofing-ok: gutter words only show with the gutterMeasure switch on
      ? `${Tap} each end and corner of the gutter.`
      : drawn === 1
        ? 'Now the next end or corner.'
        : drawn >= 3 && runs.length === 0
          ? `${Tap} the first point to close`
          : null
    : selected
      ? `${selected.feet} ft. Drag the rings to fix this run.`
      : runs.length === 0
        // roofing-ok: gutter words only show with the gutterMeasure switch on
        ? `${Tap} each end and corner of the gutter.`
        : `${Tap} the map for the next run, or ${Tap.toLowerCase()} a run to fix it.`
  const drawing = draft !== null
  /** Phones: the run list takes the toolbar's place, so it never reaches up over the header. */
  const listOnly = sheetOpen && !drawing && !choice && typing === null

  React.useEffect(() => {
    const el = pickerRef.current
    if (!wantPicker || !el) return
    setWantPicker(false)
    // Scroll the list only: scrollIntoView would also push the fixed screen's header off the top.
    const list = el.closest<HTMLElement>('[data-testid=gutter-details]')
    if (list) list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - 48
    el.focus({ preventScroll: true })
  }, [wantPicker, sheetOpen, companyOpen])

  const canTarget = !mouse
  /** Back to where the screen opened when there is nothing yet; else to the idle bar. */
  const cancelTyping = () => {
    setTyping(null)
    if (runs.length === 0 && canSave) setDraft([])
  }
  const startButtons = (
    <div className="grid grid-cols-2 gap-1.5">
      <Button variant="secondary" onClick={() => startRun()}>
        Add a run
      </Button>
      <Button variant="secondary" onClick={openTyping}>
        Type a length
      </Button>
    </div>
  )

  const chosenItem = props.items.find((i) => i.id === settings.priceItemId)

  return (
    <div data-testid="gutter-workspace" className="flex flex-col overflow-hidden overscroll-contain bg-surface-subtle text-ink max-lg:fixed max-lg:inset-0 max-lg:z-50 lg:m-3 lg:h-[calc(100dvh-5rem)] lg:min-h-[520px] lg:rounded-ui lg:border lg:border-surface-line">
      <header className="flex shrink-0 items-center gap-2 border-b border-surface-line bg-surface px-2 pb-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] lg:gap-3 lg:px-3">
        <Link
          href={backHref}
          onClick={(e) => {
            if (!atRisk) return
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
        {searching ? null : (
          <button type="button" data-testid="gutter-where" className="min-h-tap min-w-0 flex-1 text-left lg:hidden" onClick={() => setSearching(true)}>
            {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
            <span className="block truncate text-sm font-semibold text-ink">Gutters{props.forLabel ? ` · ${props.forLabel}` : ''}</span>
            <span className="block truncate text-sm text-ink">{addressText.trim() || 'Add an address'}</span>
          </button>
        )}
        <form
          className={`flex min-w-0 flex-1 gap-2 lg:ml-auto lg:max-w-xl ${searching ? '' : 'max-lg:hidden'}`}
          onSubmit={(e) => {
            e.preventDefault()
            findAddress(addressText)
            setSearching(false)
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
            <div ref={mapDivRef} data-testid="yard-map" className="map-surface absolute inset-0" style={{ touchAction: 'none' }} />
          )}
          {draft && !mapError && canTarget ? (
            <svg aria-hidden data-testid="gutter-target" className="pointer-events-none absolute left-1/2 top-1/2 h-12 w-12 -translate-x-1/2 -translate-y-1/2" viewBox="0 0 48 48" fill="none">
              <path d="M24 2v16M24 30v16M2 24h16M30 24h16" stroke="#000" strokeWidth="5" />
              <path d="M24 2v16M24 30v16M2 24h16M30 24h16" stroke="#fff" strokeWidth="2" />
              <circle cx="24" cy="24" r="2" fill="#fff" stroke="#000" />
            </svg>
          ) : null}
        </div>

        {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
        <aside aria-label="Gutter tools" className="relative flex shrink-0 flex-col border-t border-surface-line bg-surface lg:min-h-0 lg:w-[23rem] lg:border-l lg:border-t-0">
          <div className={`flex shrink-0 flex-col p-2 lg:gap-2 lg:p-3 ${listOnly ? 'max-lg:hidden ' : ''}${drawing ? 'gap-1.5 max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))]' : 'gap-2'}`}>
            {choice || typing !== null ? null : drawing ? (
              // One line of one height from the first tap to Done, so the map (and the house on it) never moves. A message
              // (an address that was not found) may take a second line: it is read whole, and the ground stays still.
              <p className={`flex min-h-7 items-baseline gap-2 text-ink ${hint ? '' : 'h-7 overflow-hidden whitespace-nowrap'}`} role="status" data-testid="gutter-status">
                {feetLine && !hint ? (
                  <span className="text-lg font-bold leading-7" data-testid="gutter-drawing-feet">
                    {feetLine}
                  </span>
                ) : null}
                {hint ? <span className="text-sm font-semibold leading-5">{hint}</span> : status ? <span className="min-w-0 truncate text-sm font-semibold leading-7">{status}</span> : null}
              </p>
            ) : (
              <p className="text-ui-sm font-semibold text-ink lg:text-ui-base" role="status" data-testid="gutter-status">
                {hint ?? status}
              </p>
            )}
            {choice ? (
              <div className="flex flex-col gap-2" role="group" aria-label="Put on quote" data-testid="gutter-choice">
                <p className="text-ui-base font-semibold text-ink">
                  {choice.feet} ft of {choice.itemName}
                </p>
                {(
                  [
                    // roofing-ok: gutter words only show with the gutterMeasure switch on
                    ['only', 'Gutters only', choice.draft.gutterOnly],
                    // roofing-ok: gutter words only show with the gutterMeasure switch on
                    ['roof', roofWords ? 'With the roof' : 'With other work', choice.draft.withOther],
                  ] as const
                ).map(([mode, label, existing]) => (
                  <div key={mode} className="flex flex-col">
                    <Button variant={mode === 'only' ? 'primary' : 'secondary'} className="!h-auto flex-col py-1.5" onClick={() => openQuote(mode)}>
                      <span>{label}</span>
                      <span className="text-sm font-normal">{existing ? draftName(existing) : 'New quote'}</span>
                    </Button>
                    {existing ? (
                      <button type="button" className={linkBtn} aria-label={`${label}: new quote`} onClick={() => openQuote(mode, true)}>
                        New quote instead
                      </button>
                    ) : null}
                  </div>
                ))}
                <button type="button" className={linkBtn} onClick={() => setChoice(null)}>
                  Cancel
                </button>
              </div>
            ) : draft ? (
              <div className="grid h-11 grid-cols-4 gap-1.5">
                {drawn === 0 && runs.length === 0 ? (
                  <Button variant="secondary" className={`whitespace-nowrap !px-1 ${canTarget ? 'col-span-2' : 'col-span-4'}`} onClick={openTyping}>
                    Type a length
                  </Button>
                ) : (
                  <Button variant="secondary" onClick={undoPoint}>
                    {drawn === 0 ? 'Cancel' : 'Undo'}
                  </Button>
                )}
                {canTarget ? (
                  <Button className="col-span-2" onClick={addAtTarget} disabled={!mapReady}>
                    Add point
                  </Button>
                ) : null}
                {drawn === 0 && runs.length === 0 ? null : (
                  // With a mouse there is no "Add point", so Done is the gold one once there is a line.
                  <Button variant={!canTarget && draftFeet >= 1 ? 'primary' : 'secondary'} className={canTarget ? '' : 'col-span-3'} onClick={() => finishRun()} disabled={draftFeet < 1}>
                    Done
                  </Button>
                )}
              </div>
            ) : typing !== null ? (
              <form
                className="flex flex-col gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault()
                  addTyped()
                }}
              >
                <label className="flex min-w-0 flex-col gap-1">
                  <span className="text-ui-sm font-semibold text-ink">Length in feet</span>
                  <Input autoFocus inputMode="numeric" value={typing} onChange={(e) => setTyping(e.target.value.replace(/[^\d]/g, '').slice(0, 4))} />
                </label>
                <Input aria-label="Where is it? (optional)" placeholder="Where? (back porch)" value={typingWhere} maxLength={GUTTER_LIMITS.maxNote} onChange={(e) => setTypingWhere(e.target.value)} />
                <div className="grid grid-cols-2 gap-1.5">
                  <Button type="button" variant="secondary" onClick={cancelTyping}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={!typedOk}>
                    Add
                  </Button>
                </div>
              </form>
            ) : (
              startButtons
            )}
          </div>

          {/* Runs and company numbers: a sheet above the bar on phones, the scrolling middle of the side panel on wide screens. */}
          <div
            data-testid="gutter-details"
            className={`${sheetOpen && !drawing && !choice ? '' : 'max-lg:hidden'} flex flex-col gap-3 overflow-y-auto border-t border-surface-line bg-surface p-3 max-lg:absolute max-lg:inset-x-0 max-lg:bottom-full max-lg:max-h-[55dvh] max-lg:shadow-lg lg:min-h-0 lg:flex-1`}
          >
            {runs.map((r, i) => (
              <section key={r.id} aria-label={`Run ${i + 1}`} data-testid="gutter-run" className={`flex flex-col gap-1 rounded-ui border p-1 pl-2 ${r.id === selectedId ? 'border-brand-700 bg-brand-50' : 'border-surface-line'}`}>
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
                    {runLabel(i + 1, r)}
                    {r.typed ? ' (typed)' : ''}
                  </button>
                  <button type="button" className={stepBtn} aria-label={`Delete run ${i + 1}`} onClick={() => deleteRun(r, i)}>
                    <Trash2 aria-hidden size={20} />
                  </button>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-ui-sm text-ink">Downspouts</span>
                  <button type="button" className={stepBtn} aria-label={`One less downspout on run ${i + 1}`} disabled={r.downspouts <= 0} onClick={() => patchRun(r.id, { downspouts: r.downspouts - 1, downspoutsSet: true })}>
                    −
                  </button>
                  <span className="w-7 text-center text-ui-base font-semibold text-ink" data-testid="gutter-downspouts">
                    {r.downspouts}
                  </span>
                  <button type="button" className={stepBtn} aria-label={`One more downspout on run ${i + 1}`} disabled={r.downspouts >= GUTTER_LIMITS.maxDownspouts} onClick={() => patchRun(r.id, { downspouts: r.downspouts + 1, downspoutsSet: true })}>
                    +
                  </button>
                  {r.note || noteOpen === r.id ? null : (
                    <button type="button" className="ml-auto min-h-tap whitespace-nowrap text-sm font-semibold text-brand-800 underline" aria-label={`Add note to run ${i + 1}`} onClick={() => setNoteOpen(r.id)}>
                      Add note
                    </button>
                  )}
                </div>
                {noteOpen === r.id ? (
                  <Input autoFocus aria-label={`Note for run ${i + 1}`} placeholder="Note for the crew (back left corner)" value={r.note ?? ''} maxLength={GUTTER_LIMITS.maxNote} onChange={(e) => patchRun(r.id, { note: e.target.value || null })} onBlur={() => setNoteOpen(null)} />
                ) : r.note ? (
                  <button type="button" className="min-h-tap break-words text-left text-ui-sm text-ink" aria-label={`Change the note on run ${i + 1}`} onClick={() => setNoteOpen(r.id)}>
                    {r.note}
                  </button>
                ) : null}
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
              </div>
            ) : null}

            {canEditSettings ? (
              <div className="flex flex-col gap-2 border-t border-surface-line pt-1" data-testid="gutter-settings">
                <button type="button" aria-expanded={companyOpen} className="flex min-h-tap items-center justify-between text-left text-ui-base font-semibold text-ink" onClick={() => setCompanyOpen((v) => !v)}>
                  Company settings <span aria-hidden>{companyOpen ? '▲' : '▼'}</span>
                </button>
                {companyOpen ? (
                  <>
                  <label className="flex flex-col gap-1">
                    {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
                    <span className="text-ui-sm font-semibold text-ink">Gutter price book item (priced by the foot)</span>
                    <select ref={pickerRef} className="min-h-tap w-full rounded-ui border border-surface-line bg-white px-2 text-base text-ink" value={chosenItem ? chosenItem.id : ''} onChange={(e) => void saveSettings({ priceItemId: e.target.value || null })}>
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
                  <p className="text-ui-sm text-ink">New runs get one downspout for every {settings.downspoutSpacingFt} ft.</p>
                    {settingsMsg ? (
                      <p className="text-ui-base text-ink" role="status">
                        {settingsMsg}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          <div data-testid="gutter-save-bar" className={`${drawing ? 'hidden' : choice || typing !== null ? 'max-lg:hidden' : 'flex'} shrink-0 flex-col gap-2 border-t border-surface-line bg-surface p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:p-3`}>
            <p className="text-ui-lg font-bold text-ink" data-testid="gutter-total">
              {gutterSummary(totals)}
            </p>
            {deleted ? (
              <p className="text-ui-sm font-semibold text-ink" role="status" data-testid="gutter-msg">
                Run {deleted.index + 1} deleted.{' '}
                <button type="button" className={linkBtn} onClick={undoDelete}>
                  Undo
                </button>
              </p>
            ) : msg ? (
              <p className={`text-ui-sm font-semibold ${msg.ok ? 'text-ink' : 'text-danger'}`} role="status" data-testid="gutter-msg">
                {msg.text}{' '}
                {msg.chooseItem && canEditSettings ? (
                  <button
                    type="button"
                    className={linkBtn}
                    onClick={() => {
                      setSheetOpen(true)
                      setCompanyOpen(true)
                      setWantPicker(true)
                    }}
                  >
                    Choose it
                  </button>
                ) : null}
              </p>
            ) : !canSave && cannotSaveReason ? (
              <p className="text-ui-sm text-ink">{cannotSaveReason}</p>
            ) : !refs.opportunityId && canQuote && runs.length > 0 ? (
              // roofing-ok: gutter words only show with the gutterMeasure switch on
              <p className="text-ui-sm text-ink">To put this on a quote, open Measure gutters from the deal.</p>
            ) : null}
            <div className="flex gap-1.5">
              <button type="button" aria-expanded={sheetOpen} onClick={() => setSheetOpen((v) => !v)} className="inline-flex min-h-tap shrink-0 items-center gap-1 rounded-ui border border-surface-line bg-surface px-2 text-ui-sm font-semibold text-ink lg:hidden">
                Runs ({runs.length}) <span aria-hidden>{sheetOpen ? '▼' : '▲'}</span>
              </button>
              <Button className="min-w-0 flex-1" variant={quoting ? 'secondary' : 'primary'} onClick={() => void once(save)} disabled={!canSave || !unsaved || drawing || busy}>
                {runs.length > 0 && !unsaved ? 'Saved' : 'Save'}
              </Button>
              {quoting ? (
                <Button className="min-w-0 flex-[2]" onClick={() => void putOnQuote()} disabled={runs.length === 0 || drawing || busy || (unsaved && !canSave)}>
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
