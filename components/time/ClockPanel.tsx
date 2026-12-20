'use client'

import { useState } from 'react'

import { clockTime, type Clock, type ClockPerson } from './useClock'

const btn = 'inline-flex min-h-[48px] items-center justify-center rounded-lg px-4 text-base font-semibold disabled:cursor-not-allowed disabled:border-gray-300 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400'
const primary = `${btn} bg-[#2c2c2a] text-white`
const outline = `${btn} border-2 border-[#2c2c2a] bg-white text-[#2c2c2a]`

type Where = { workOrderId?: string | null; jobId?: string | null }
type LotChoice = { workOrderId: string; label: string }
// Crew field UI: the same sun-readable, big-target style as the rest of this panel (and the crew page's checklist rows).
const lotNote = 'rounded-lg bg-[#e8f3ea] px-3 py-2 text-base font-semibold' // ui-ok: crew field UI, matches "Clocked in here"
const lotCard = 'flex flex-col gap-2 rounded-xl border-2 border-[#2c2c2a] bg-white p-4 text-[#2c2c2a]' // ui-ok: crew field UI, matches the clock panel card
const lotRowOn = 'flex min-h-[52px] w-full items-center gap-3 rounded-lg border-2 px-3 text-left text-lg font-semibold border-green-800 bg-green-50' // ui-ok: crew field UI, same as the crew checklist rows
const lotRowOff = 'flex min-h-[52px] w-full items-center gap-3 rounded-lg border-2 px-3 text-left text-lg font-semibold border-[#2c2c2a] bg-white' // ui-ok: crew field UI, same as the crew checklist rows
const lotBoxOn = 'flex h-7 w-7 shrink-0 items-center justify-center rounded border-2 text-xl leading-none border-green-800 bg-green-800 text-white' // ui-ok: crew field UI checkbox
const lotBoxOff = 'flex h-7 w-7 shrink-0 items-center justify-center rounded border-2 text-xl leading-none border-[#2c2c2a] bg-white' // ui-ok: crew field UI checkbox
const lotStart = `${btn} bg-green-800 text-white` // ui-ok: crew field UI, same green as "Clock in crew here"

function isHere(p: ClockPerson, w: Where): boolean {
  if (!p.open) return false
  // On several lots at once: "here" on each of them.
  if (w.workOrderId && (p.open.workOrderIds?.length ?? 0) > 1) return p.open.workOrderIds!.includes(w.workOrderId)
  return w.workOrderId ? p.open.workOrderId === w.workOrderId : !!w.jobId && p.open.jobId === w.jobId
}

/**
 * The crew's clock at the top of the crew phone page (and of the job page card): failed / waiting taps, who is tapping,
 * "what time did you finish yesterday?", who is clocked in where, Lunch, Clock out, machines. Field UI: big targets,
 * dark text, one obvious button.
 */
export function ClockPanel({
  clock,
  selected,
  setSelected,
  placeLabel,
  title = 'Time clock',
  notices = true,
  hidePicker = false,
}: {
  clock: Clock
  selected: string[]
  setSelected: (ids: string[]) => void
  /** Failed / waiting taps, who is tapping, finish-time questions. Off when the day clock card above already shows them. */
  notices?: boolean
  /** The day clock card owns "who's here today" (one picker per screen). */
  hidePicker?: boolean
  /** Where an open clock is ("Stop 2 — 12 Oak St"); null = unknown here. */
  placeLabel: (open: NonNullable<ClockPerson['open']>) => string | null
  title?: string
}) {
  const { state, tap, latestOpen } = clock
  // Right before a clock-out, re-read who is clocked in (a stale screen must not miss or invent anyone).
  const clockOut = async (forTravel: boolean, endOfDay = false) => {
    const ids = await latestOpen()
    if (ids.length) void tap('clock_out', { userIds: ids, forTravel, ...(endOfDay ? { endOfDay: true } : {}) })
  }
  // "Done for the day" while the day clock runs ends the DAY too (a job tap alone would leave it running into a forgotten-clock flag).
  const endDay = async () => {
    const ids = await clock.latestOnClock()
    if (ids.length) void tap('day_end', { userIds: ids })
  }
  const [confirmOut, setConfirmOut] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  if (!state || state.people.length === 0) return null
  if (!state.ready) return <p className="rounded-lg border-2 border-[#2c2c2a] bg-white p-3 text-base">The time clock isn’t ready yet — ask the office.</p>
  const tz = state.timeZone
  const open = state.people.filter((p) => p.open)
  const onBreak = open.length > 0 && open.every((p) => p.onBreak)
  const first = open.reduce<ClockPerson | null>((a, p) => (!a || (p.open!.startedAt < a.open!.startedAt) ? p : a), null)
  const where = first?.open ? placeLabel(first.open) : null
  const multi = state.people.length > 1
  // With the day clock running the stop clock only says "done at this stop" — the day itself ends on the day clock.
  const dayOn = state.people.some((p) => !!p.shift)

  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-xl border-2 border-[#2c2c2a] bg-white p-4 text-[#2c2c2a]">
      <h2 className="text-lg font-bold">{title}</h2>

      {notices ? <ClockNotices clock={clock} /> : null}

      {open.length === 0 ? (
        <>
          <p className="text-base">{state.people.some((p) => p.travelling) ? 'On the road to the next stop (drive time is paid). Clock in when you get there.' : multi ? 'Not clocked in. Who’s here today?' : 'Not clocked in.'}</p>
          {multi && !hidePicker ? (
            <div className="flex flex-wrap gap-2">
              {state.people.map((p) => {
                const on = selected.includes(p.userId)
                return (
                  <button
                    key={p.userId}
                    type="button"
                    aria-pressed={on}
                    className={`${btn} border-2 ${on ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : 'border-[#2c2c2a] bg-white text-[#2c2c2a] line-through'}`}
                    onClick={() => setSelected(on ? selected.filter((id) => id !== p.userId) : [...selected, p.userId])}
                  >
                    {on ? '✓ ' : ''}
                    {p.name}
                  </button>
                )
              })}
            </div>
          ) : null}
        </>
      ) : (
        <>
          <p className="text-base">
            <span className="font-bold">{onBreak ? 'At lunch' : 'Clocked in'}</span>
            {` — ${open.length === state.people.length && multi ? 'whole crew' : open.map((p) => p.name).join(', ')}`}
            {where ? ` at ${where}` : ''}
            {first?.open && first.open.entryId !== 'pending' ? ` since ${clockTime(first.open.startedAt, tz)}` : ''}
          </p>
          <div className="grid grid-cols-2 gap-2">
            {dayOn ? null : (
              <button type="button" className={outline} onClick={() => void tap(onBreak ? 'break_end' : 'break_start', { userIds: open.map((p) => p.userId) })}>
                {onBreak ? 'Back from lunch' : 'Lunch'}
              </button>
            )}
            <button type="button" className={`${primary} ${dayOn ? 'col-span-2' : ''}`} onClick={() => setConfirmOut(true)}>
              {dayOn ? 'Done at this stop' : multi ? 'Clock out crew' : 'Clock out'}
            </button>
          </div>
          {confirmOut ? (
            <div className="flex flex-col gap-2 border-t-2 border-[#e5e3dc] pt-3">
              <p className="text-base font-bold">{dayOn ? 'Done at this stop?' : multi ? 'Clock out the crew?' : 'Clock out?'}</p>
              <button
                type="button"
                className={primary}
                onClick={() => {
                  setConfirmOut(false)
                  // Not "done for the day" while a day clock is showing; otherwise the server (day first) decides whether that ends the day too.
                  void clockOut(false, !dayOn)
                }}
              >
                {dayOn ? 'Yes — done here (the day clock keeps running)' : 'Yes — done for the day'}
              </button>
              {dayOn ? (
                <button
                  type="button"
                  className={primary}
                  onClick={() => {
                    setConfirmOut(false)
                    void endDay()
                  }}
                >
                  Done here — and end the day
                </button>
              ) : null}
              {dayOn ? <p className="text-base">{`Ending the day clocks out: ${state.people.filter((p) => p.open || p.shift).map((p) => p.name).join(', ')}.`}</p> : null}
              <button
                type="button"
                className={outline}
                onClick={() => {
                  setConfirmOut(false)
                  void clockOut(true)
                }}
              >
                Driving to the next stop
              </button>
              <button type="button" className={outline} onClick={() => setConfirmOut(false)}>
                Cancel
              </button>
            </div>
          ) : null}
        </>
      )}

      {state.equipment.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {state.equipment.map((e) => (
            <li key={e.entryId} className="flex items-center justify-between gap-2 rounded-lg bg-[#f7f6f2] px-3 py-2 text-base">
              <span>
                <span className="font-bold">{e.name}</span> running since {clockTime(e.startedAt, tz)}
              </span>
              <button type="button" className={outline} disabled={e.entryId.startsWith('pending')} onClick={() => void tap('equipment_stop', { entryId: e.entryId })}>
                Stop
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {open.length > 0 && state.equipmentChoices.length > 0 ? (
        <div className="flex flex-col gap-2">
          <button type="button" className={outline} aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>
            {moreOpen ? 'Close equipment list' : 'Equipment time'}
          </button>
          {moreOpen ? (
            <div className="grid grid-cols-1 gap-2">
              {state.equipmentChoices
                .filter((c) => !state.equipment.some((e) => e.name === c.name))
                .map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={outline}
                    onClick={() => {
                      setMoreOpen(false)
                      void tap('equipment_start', { pricebookItemId: c.id })
                    }}
                  >
                    {`Start ${c.name}`}
                  </button>
                ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

/**
 * The notes at the top of any clock screen: taps that didn’t go through, taps waiting for signal, who is using a shared
 * crew phone, and “what time did you finish?” for a clock left running. One component for the stop clock and the day clock.
 */
export function ClockNotices({ clock }: { clock: Clock }) {
  const { state, pending, failed, dismissFailed, tap, setTapper, tappedBy, leads } = clock
  const [answers, setAnswers] = useState<Record<string, string>>({})
  if (!state || state.people.length === 0 || !state.ready) return null
  const tz = state.timeZone
  const needTapper = leads.length > 1 && !tappedBy
  return (
    <>
      {failed.map((f) => (
        <div key={f.id} role="alert" className="flex flex-col gap-2 rounded-lg border-2 border-red-700 bg-white p-3 text-base">
          <p className="font-semibold text-red-800">A tap didn’t go through: {f.error}</p>
          <button type="button" className={outline} onClick={() => dismissFailed(f.id)}>
            OK
          </button>
        </div>
      ))}
      {pending > 0 ? <p className="rounded-lg bg-[#fff4cc] px-3 py-2 text-base">{`${pending} tap${pending === 1 ? '' : 's'} waiting for signal — they’ll send on their own. Times are kept.`}</p> : null}

      {needTapper ? (
        <div className="flex flex-col gap-2">
          <p className="text-base font-semibold">Who’s using this phone?</p>
          <div className="grid grid-cols-2 gap-2">
            {leads.map((l) => (
              <button key={l.userId} type="button" className={outline} onClick={() => setTapper(l.userId)}>
                {l.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {state.finishQuestions.map((q) => (
        <form
          key={q.entryId}
          className="flex flex-col gap-2 rounded-lg bg-[#fff4cc] p-3"
          onSubmit={(e) => {
            e.preventDefault()
            const t = answers[q.entryId]
            if (t) void tap('finish_answer', { entryId: q.entryId, finishTime: t })
          }}
        >
          <label className="flex flex-col gap-1 text-base font-semibold">
            {`What time did ${q.name} finish on ${new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'short', day: 'numeric' }).format(new Date(q.startedAt))}?`}
            <span className="text-sm font-normal">{`The clock was left running, so it stopped at ${clockTime(q.stoppedAt, tz)}.`}</span>
            <input type="time" required className="min-h-[48px] rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-base" value={answers[q.entryId] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.entryId]: e.target.value })} />
          </label>
          <button type="submit" className={primary} disabled={!answers[q.entryId]}>
            Save finish time
          </button>
        </form>
      ))}
    </>
  )
}

/**
 * The one button on a stop / job: "Clock in crew here", "Move crew here?" when the crew is clocked in somewhere else,
 * or a plain "Clocked in here" line.
 */
export function ClockHereButton({ clock, where, selected, selfOnly = false }: { clock: Clock; where: Where; selected: string[]; selfOnly?: boolean }) {
  const [confirmMove, setConfirmMove] = useState(false)
  const { state, tap } = clock
  if (!state || state.people.length === 0 || !state.ready) return null
  const here = state.people.filter((p) => isHere(p, where))
  const elsewhere = state.people.filter((p) => p.open && !isHere(p, where))
  const crewWord = state.people.length > 1 && !selfOnly ? 'crew' : null
  if (here.length > 0 && elsewhere.length === 0) {
    const since = here.reduce((a, p) => (p.open!.startedAt < a ? p.open!.startedAt : a), here[0].open!.startedAt)
    const lots = here[0].open!.workOrderIds ?? []
    const sinceText = here[0].open!.entryId === 'pending' ? '' : ` since ${clockTime(since, state.timeZone)}`
    if (lots.length > 1 && where.workOrderId) {
      // On several lots: this lot's time is shared evenly. "Done with this lot" keeps the clock on the others (re-split from now).
      const rest = lots.filter((id) => id !== where.workOrderId)
      return (
        <div className="col-span-2 flex flex-col gap-2">
          <p className={lotNote}>{`Clocked in here and on ${rest.length} other lot${rest.length === 1 ? '' : 's'}${sinceText} — time is split evenly`}</p>
          <button
            type="button"
            className={outline}
            onClick={() => void tap('clock_in', { ...(rest.length > 1 ? { workOrderIds: rest } : { workOrderId: rest[0] }), userIds: here.map((p) => p.userId) })}
          >
            Done with this lot
          </button>
        </div>
      )
    }
    return <p className="col-span-2 rounded-lg bg-[#e8f3ea] px-3 py-2 text-base font-semibold">{`Clocked in here${sinceText}`}</p>
  }
  if (elsewhere.length > 0) {
    return confirmMove ? (
      <div className="col-span-2 flex flex-col gap-2">
        <p className="text-base font-bold">{crewWord ? 'Move the crew to this stop?' : 'Move your clock here?'}</p>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={outline} onClick={() => setConfirmMove(false)}>
            Cancel
          </button>
          <button
            type="button"
            className={primary}
            onClick={() => {
              setConfirmMove(false)
              void tap('clock_in', { ...where, userIds: [...elsewhere, ...here].map((p) => p.userId) })
            }}
          >
            {crewWord ? 'Move crew' : 'Move here'}
          </button>
        </div>
      </div>
    ) : (
      <button type="button" className={`${primary} col-span-2`} onClick={() => setConfirmMove(true)}>
        {crewWord ? 'Move crew here' : 'Move my clock here'}
      </button>
    )
  }
  // Only the people ticked as here (a solo person is always "here").
  const ids = crewWord ? selected.filter((id) => state.people.some((p) => p.userId === id)) : state.people.map((p) => p.userId)
  return (
    <button type="button" className={`${btn} col-span-2 bg-green-800 text-white`} disabled={ids.length === 0} onClick={() => void tap('clock_in', { ...where, userIds: ids })}>
      {crewWord ? (ids.length ? `Clock in crew here (${ids.length})` : 'Tick who’s here first') : 'Clock in'}
    </button>
  )
}

/**
 * "Start on several lots" (sod crews work 2–3 lots side by side): tick the lots, Start once. ONE clock per person carries them
 * all and the job time is split evenly between them (pay is the same as one clock). Shown only with 2+ open lot stops today.
 */
export function SeveralLotsStart({ clock, lots, selected }: { clock: Clock; lots: LotChoice[]; selected: string[] }) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const { state, tap } = clock
  if (!state || state.people.length === 0 || !state.ready || lots.length < 2) return null
  const crew = state.people.length > 1
  // Who: everyone on the clock now moves (like "Move crew here"); nobody on yet → the people ticked as here today.
  const onClock = state.people.filter((p) => p.open).map((p) => p.userId)
  const ids = onClock.length ? onClock : crew ? selected.filter((id) => state.people.some((p) => p.userId === id)) : state.people.map((p) => p.userId)
  const ready = picked.length >= 2 && ids.length > 0
  if (!open) {
    return (
      <button type="button" className={outline} onClick={() => setOpen(true)}>
        Start on several lots
      </button>
    )
  }
  return (
    <div className={lotCard} data-testid="several-lots">
      <p className="text-base font-bold">Which lots are you working side by side?</p>
      <p className="text-base">The time is split evenly between the lots you tick.</p>
      <ul className="flex flex-col gap-2">
        {lots.map((l) => {
          const on = picked.includes(l.workOrderId)
          return (
            <li key={l.workOrderId}>
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                className={on ? lotRowOn : lotRowOff}
                onClick={() => setPicked(on ? picked.filter((x) => x !== l.workOrderId) : [...picked, l.workOrderId])}
              >
                <span aria-hidden className={on ? lotBoxOn : lotBoxOff}>
                  {on ? '✓' : ''}
                </span>
                <span className="min-w-0 break-words">{l.label}</span>
              </button>
            </li>
          )
        })}
      </ul>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          className={outline}
          onClick={() => {
            setOpen(false)
            setPicked([])
          }}
        >
          Cancel
        </button>
        <button
          type="button"
          className={lotStart}
          disabled={!ready}
          onClick={() => {
            void tap('clock_in', { workOrderIds: lots.map((l) => l.workOrderId).filter((id) => picked.includes(id)), userIds: ids })
            setOpen(false)
            setPicked([])
          }}
        >
          {picked.length >= 2 ? `Start on ${picked.length} lots` : 'Tick 2 or more'}
        </button>
      </div>
      {crew && ids.length === 0 ? <p className="text-base">Tick who’s here first.</p> : null}
    </div>
  )
}
