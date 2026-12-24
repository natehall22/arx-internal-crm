'use client'

import { useEffect, useState } from 'react'

import { crewCard } from '@/components/crew/ui'
import { durationText } from '@/lib/crew-flow'
import { formatDateWeekday } from '@/lib/format'
import { calendarDateYmdInTimezone } from '@/lib/scheduling-prompt'

import { ClockNotices } from './ClockPanel'
import { clockTime, type Clock, type ClockPerson } from './useClock'

const btn = 'inline-flex min-h-[48px] items-center justify-center rounded-lg px-4 text-base font-semibold disabled:cursor-not-allowed disabled:border-gray-300 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400'
const primary = `${btn} bg-[#2c2c2a] text-white`
const outline = `${btn} border-2 border-[#2c2c2a] bg-white text-[#2c2c2a]`
// The crew day flow's day card (crew phone page): same sun-readable field style as the rest of the crew page.
/** A day clock can't honestly run past a day (forgotten clocks are stopped on read, `autoCloseForgotten`): never show 1000 h. */
const MAX_SHOWN_MS = 24 * 3600_000
const flowCard = `${crewCard} flex flex-col gap-2`
const flowStart = 'look-btn-primary inline-flex min-h-[64px] w-full items-center justify-center rounded-xl bg-green-800 px-4 text-2xl font-extrabold text-white disabled:bg-gray-200 disabled:text-ink' // ui-ok: crew field UI, the green Start day

/** Re-render every half minute so the running time moves. */
function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), everyMs)
    return () => window.clearInterval(t)
  }, [everyMs])
  return now
}

/** A clock still running late: since when (the day, once it isn't today), and that it stops by itself and they'll be asked. */
function LateClock({ startedAt, tz, now }: { startedAt: string; tz: string; now: number }) {
  const day = calendarDateYmdInTimezone(tz, new Date(startedAt))
  const since = day === calendarDateYmdInTimezone(tz, new Date(now)) ? clockTime(startedAt, tz) : formatDateWeekday(day)
  return (
    <div role="status" className="rounded-ui border border-amber-600 bg-[#fff4cc] px-3 py-2 text-base text-[#2c2c2a]" data-testid="late-clock">
      <p className="text-lg font-bold">{`Clock still on since ${since}`}</p>
      <p>It stops on its own. You’ll be asked when you finished.</p>
    </div>
  )
}

/** "2:14" — hours and minutes since an instant (never negative: a phone a little behind shows 0:00). */
export function runningTime(startedAt: string, now: number): string {
  const mins = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 60_000))
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`
}

/** What a crew member sees when only their lead clocks the crew: no buttons. */
export function ReadOnlyDayStatus({ person, tz, title = 'My day', clock }: { person: ClockPerson; tz: string; title?: string; clock?: Clock }) {
  const sh = person.shift
  return (
    <section aria-label={title} className={`${crewCard} flex flex-col gap-2 !p-4`}>
      <h2 className="text-lg font-bold">{title}</h2>
      {clock ? <ClockNotices clock={clock} /> : null}
      <p className="text-base font-semibold">
        {sh ? `Day started${sh.startedBy ? ` by ${sh.startedBy}` : ''} at ${clockTime(sh.startedAt, tz)} · you’re on the clock` : 'Your lead hasn’t started the day.'}
      </p>
      {person.onBreak ? <p className="text-base">On lunch.</p> : null}
      <p className="text-base">Your crew lead clocks the crew in and out.</p>
      {/* A clock this person started themselves before the lead-only rule can still be ended by them. */}
      {clock && person.selfStarted ? (
        <button type="button" className={outline} onClick={() => void clock.tap('day_end', { userIds: [person.userId] })}>
          End my clock
        </button>
      ) : null}
    </section>
  )
}

/** Paid hours today so far for these people, as the server counted them (paid time rule; breaks out). Undefined servers count 0. */
export function paidDayHours(people: Array<{ paidTodaySeconds?: number }>): number {
  return Math.round((people.reduce((a, p) => a + (p.paidTodaySeconds ?? 0), 0) / 3600) * 100) / 100
}

function hoursLabel(hours: number): string {
  const mins = Math.round(hours * 60)
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`
}

/**
 * The day clock: ONE huge round button — green “Start day”, then red “End day” with the running time — and a smaller
 * Break toggle. Pay is the whole day (driving, loading, fuel, dump runs), so no stop has to be tapped. A crew lead starts
 * the day for the crew (everyone ticked; untick whoever isn’t working) and ends it for all or one person; a signed-in
 * crew member starts and ends their own. Same taps, offline queue and rules as the stop clock (one clock system).
 * ONE home for the day clock: the crew phone page and Today / My day both render this. `viewerUserId` narrows the card to
 * that one person (an embedded "My day"); `onPaidHours` reports their paid hours today (union of day, stops and travel,
 * breaks out) whenever it changes, and the same number shows under the button.
 */
export function DayClockCard({
  clock,
  selected,
  setSelected,
  title = 'Day clock',
  viewerUserId = null,
  onPaidHours,
  variant = 'full',
  compactNotices = false,
}: {
  clock: Clock
  selected: string[]
  setSelected: (ids: string[]) => void
  title?: string
  /** Show only this person (their own day). Omit for the whole roster the clock returned (a crew lead's crew). */
  viewerUserId?: string | null
  /** Paid hours today so far for the people shown (2 decimals). */
  onPaidHours?: (hours: number) => void
  /**
   * 'flow' = the crew phone page's day flow (2026-12-19): Start day with the remembered crew in one line ("Crew: … · Change"), then a
   * one-line status with Break. End day lives at the bottom of that page (EndDayCard), so this card has no End day in that mode.
   */
  variant?: 'full' | 'flow'
  /** Today: the finish-time question in two lines, under the Start day button. */
  compactNotices?: boolean
}) {
  const { state, tap, latestOnClock } = clock
  const now = useNow()
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [perPerson, setPerPerson] = useState(false)
  const [changing, setChanging] = useState(false)
  const shown = state ? (viewerUserId ? state.people.filter((p) => p.userId === viewerUserId) : state.people) : []
  const paidHours = paidDayHours(shown)
  useEffect(() => {
    if (onPaidHours && state) onPaidHours(paidHours)
  }, [onPaidHours, state, paidHours])
  if (!state || shown.length === 0) return null
  if (!state.ready) return <p className="rounded-lg border-2 border-[#2c2c2a] bg-white p-3 text-base">The time clock isn’t ready yet — ask the office.</p>
  const tz = state.timeZone
  // A plain crew member (their crew has a lead): the status only — the lead starts and ends the day and clocks the crew in.
  if (shown.every((p) => p.readOnly)) return <ReadOnlyDayStatus person={shown[0]} tz={tz} title={title} clock={clock} />
  const people = shown
  const multi = people.length > 1
  const onShift = people.filter((p) => !!p.shift)
  const idle = people.filter((p) => !p.shift)
  const onClock = people.filter((p) => p.shift || p.open)
  const anyBreak = onClock.some((p) => p.onBreak)
  const everyBreak = onClock.length > 0 && onClock.every((p) => p.onBreak)
  const started = onShift.length > 0
  const earliest = onShift.reduce<string | null>((a, p) => (!a || p.shift!.startedAt < a ? p.shift!.startedAt : a), null)
  const startIds = selected.filter((id) => idle.some((p) => p.userId === id))
  const late = onShift.some((p) => p.shiftLate)
  const namesUnderStart = compactNotices && multi && !started && idle.length > 0

  const endDay = async (ids?: string[]) => {
    setConfirmEnd(false)
    setPerPerson(false)
    // Fresh list of who is on the clock: a stale screen must not leave anyone's day running.
    const fresh = ids ?? (viewerUserId ? (await latestOnClock()).filter((id) => id === viewerUserId) : await latestOnClock())
    if (fresh.length) void tap('day_end', { userIds: fresh })
  }

  const picker = (list: ClockPerson[], centered = false) => (
    <div className={`flex flex-wrap gap-2${centered ? ' w-full justify-center' : ''}`}>
      {list.map((p) => {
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
  )

  if (variant === 'flow') {
    const crewNames = people.filter((p) => selected.includes(p.userId)).map((p) => p.name)
    return (
      <section aria-label={title} className={flowCard} data-testid="flow-day">
        <ClockNotices clock={clock} showQueue={false} />
        {late ? <LateClock startedAt={earliest!} tz={tz} now={now} /> : null}
        {started ? (
          <>
            {/* One slim line (owner 2026-12-22): when, how long, who. */}
            <p className="text-base">
              <span className="font-bold">{everyBreak ? 'On break' : 'Day started'} {earliest ? `${clockTime(earliest, tz)}${now - Date.parse(earliest) < MAX_SHOWN_MS ? ` · ${durationText(now - Date.parse(earliest))}` : ''}` : ''}</span>
              {` · ${onShift.length === people.length && multi ? 'whole crew' : onShift.map((p) => p.name).join(', ')}`}
            </p>
            {/* At a stop, Pause sits on the running job; between stops the break is here. */}
            {onClock.length > 0 && !people.some((p) => p.open) ? (
              <button type="button" aria-pressed={everyBreak} className={outline} onClick={() => void tap(anyBreak ? 'break_end' : 'break_start', { userIds: anyBreak ? onClock.filter((p) => p.onBreak).map((p) => p.userId) : onClock.map((p) => p.userId) })}>
                {anyBreak ? 'Back from break' : 'Break'}
              </button>
            ) : null}
            {idle.length > 0 ? (
              <button type="button" className={outline} aria-expanded={changing} onClick={() => setChanging(!changing)}>
                {changing ? 'Close' : `Start ${idle.length === 1 ? idle[0].name : `${idle.length} more`} later in the day`}
              </button>
            ) : null}
            {changing && idle.length > 0 ? (
              <>
                {picker(idle)}
                <button type="button" className={primary} disabled={startIds.length === 0} onClick={() => void tap('day_start', { userIds: startIds })}>
                  {startIds.length ? `Start day for ${startIds.length} more` : 'Tick who’s starting'}
                </button>
              </>
            ) : null}
          </>
        ) : (
          <>
            <button
              type="button"
              className={flowStart}
              disabled={startIds.length === 0}
              onClick={() => void tap('day_start', { userIds: startIds })}
            >
              Start day
            </button>
            {multi ? (
              <p className="text-base">
                <span className="font-semibold">Crew: </span>
                {crewNames.length ? crewNames.join(', ') : 'nobody ticked'}
                {' · '}
                <button type="button" className="min-h-[48px] px-1 font-bold underline" aria-expanded={changing} onClick={() => setChanging(!changing)}>
                  {changing ? 'Done' : 'Change'}
                </button>
              </p>
            ) : null}
            {multi && changing ? picker(idle) : null}
          </>
        )}
      </section>
    )
  }

  return (
    <section aria-label={title} data-day-not-started={started ? undefined : true} className={`${crewCard} flex flex-col gap-3 !p-4`}>
      <h2 className="text-lg font-bold">{title}</h2>
      <ClockNotices clock={clock} compact={compactNotices} only={compactNotices ? 'alerts' : undefined} />

      {late ? <LateClock startedAt={earliest!} tz={tz} now={now} /> : null}

      <p className="text-center text-base">
        {started
          ? `${everyBreak ? 'On break' : 'Day started'} — ${onShift.length === people.length && multi ? 'whole crew' : onShift.map((p) => p.name).join(', ')}`
          : multi
            ? 'Day not started. Who’s working today?'
            : 'Day not started.'}
        {started && earliest ? ` · since ${clockTime(earliest, tz)}` : ''}
      </p>

      <div className="flex justify-center">
        {started ? (
          <button
            type="button"
            aria-label={`End day, running ${runningTime(earliest!, now)}`}
            className="flex h-44 w-44 flex-col items-center justify-center gap-1 rounded-full bg-red-700 text-white shadow-lg active:bg-red-800"
            onClick={() => setConfirmEnd(true)}
          >
            <span className="text-2xl font-extrabold">End day</span>
            <span className="text-xl font-semibold tabular-nums">{runningTime(earliest!, now)}</span>
          </button>
        ) : (
          <button
            type="button"
            aria-label={startIds.length ? `Start day${multi ? ` (${startIds.length})` : ''}` : 'Start day — tick who is working first'}
            className="flex h-44 w-44 flex-col items-center justify-center gap-1 rounded-full bg-green-800 text-white shadow-lg active:bg-green-900 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
            disabled={startIds.length === 0}
            onClick={() => void tap('day_start', { userIds: startIds })}
          >
            <span className="text-2xl font-extrabold">Start day</span>
            {multi ? <span className="text-base font-semibold">{startIds.length ? `${startIds.length} on the crew` : 'Tick who’s working'}</span> : null}
          </button>
        )}
      </div>

      {/* Today reads Start day, names, finish question: nothing but the card's title above the button, so it is on a phone's first screen. */}
      {namesUnderStart ? picker(idle, true) : null}
      {compactNotices ? <div className="flex flex-col gap-2 empty:hidden sm:mx-auto sm:w-full sm:max-w-[480px]"><ClockNotices clock={clock} compact only="questions" /></div> : null}

      {confirmEnd ? (
        <div className="flex flex-col gap-2 border-t-2 border-[#e5e3dc] pt-3">
          <p className="text-base font-bold">{multi ? 'End the day for everyone on the clock?' : 'End your day?'}</p>
          <button type="button" className={`${btn} bg-red-700 text-white`} onClick={() => void endDay()}>
            Yes — end day
          </button>
          <button type="button" className={outline} onClick={() => setConfirmEnd(false)}>
            Cancel
          </button>
        </div>
      ) : null}

      {onClock.length > 0 ? (
        <button type="button" aria-pressed={everyBreak} className={outline} onClick={() => void tap(anyBreak ? 'break_end' : 'break_start', { userIds: anyBreak ? onClock.filter((p) => p.onBreak).map((p) => p.userId) : onClock.map((p) => p.userId) })}>
          {anyBreak ? 'Back from break' : 'Break'}
        </button>
      ) : null}

      {paidHours > 0 ? <p className="text-center text-base font-semibold">{`${multi ? 'Crew paid today' : 'Paid today so far'}: ${hoursLabel(paidHours)}`}</p> : null}

      {multi && !namesUnderStart && (started || idle.length > 0) ? (
        <div className="flex flex-col gap-2">
          {started ? <p className="text-base font-semibold">{idle.length > 0 ? 'Tick who’s at the next stop · tick the rest to start their day' : 'Tick who’s at the next stop'}</p> : null}
          {picker(started ? people : idle)}
          {started && idle.length > 0 ? (
            <button type="button" className={primary} disabled={startIds.length === 0} onClick={() => void tap('day_start', { userIds: startIds })}>
              {startIds.length ? `Start day for ${startIds.length} more` : 'Tick who’s starting'}
            </button>
          ) : null}
        </div>
      ) : null}

      {multi && onShift.length > 1 ? (
        <div className="flex flex-col gap-2">
          <button type="button" className={outline} aria-expanded={perPerson} onClick={() => setPerPerson(!perPerson)}>
            {perPerson ? 'Close' : 'End day for one person'}
          </button>
          {perPerson
            ? onShift.map((p) => (
                <button key={p.userId} type="button" className={outline} onClick={() => void endDay([p.userId])}>
                  {`End day: ${p.name}`}
                </button>
              ))
            : null}
        </div>
      ) : null}
    </section>
  )
}
