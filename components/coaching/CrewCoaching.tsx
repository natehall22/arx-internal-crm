'use client'

import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { FillBar } from '@/components/ui/fill-bar'
import { StatTiles } from '@/components/ui/stat-tiles'
import { ARROW_SHAPE, ARROW_WORD, durationWords, oneDecimal, type CrewCard } from '@/lib/crew-coaching'

const LOAD_FAILED = 'The crews could not be loaded. Try again.'
const perDay = (c: CrewCard) => (c.month.jobsPerDay === null ? '—' : oneDecimal(c.month.jobsPerDay))
const onJobs = (c: CrewCard) => (c.month.timeOnJobs === null ? '—' : `${Math.round(c.month.timeOnJobs * 100)}%`)
const unit = (c: CrewCard, n: number | string) => (String(n) === '1' ? c.noun : `${c.noun}s`)

/** Better / same / slower, in a shape and in words. */
function ArrowWords({ card }: { card: CrewCard }) {
  if (!card.arrow) return <span className="text-ui-sm font-semibold">Too soon to compare</span>
  return (
    <span className="text-ui-sm font-semibold">
      <span aria-hidden="true">{ARROW_SHAPE[card.arrow]} </span>
      {ARROW_WORD[card.arrow]}
    </span>
  )
}

const COLUMNS = 'sm:grid-cols-[minmax(0,1fr)_9rem_6rem_6rem_11rem]'

/** The crews, as the sales list is drawn: one row each, every row opens that crew. */
function CrewList({ crews, onOpen }: { crews: CrewCard[]; onOpen: (id: string) => void }) {
  return (
    <Card className="overflow-hidden">
      <div aria-hidden="true" className={`hidden gap-x-3 border-b border-surface-line px-4 py-2 text-ui-sm font-semibold text-ink sm:grid ${COLUMNS}`}>
        <span>Crew</span>
        <span>For the size</span>
        <span className="text-right">A day<span className="block font-normal">this month</span></span>
        <span className="text-right">Time on jobs<span className="block font-normal">of the clock</span></span>
        <span className="text-right">Trend</span>
      </div>
      <ul aria-label="Crews" className="m-0 list-none p-0">
        {crews.map((c) => (
          <li key={c.id} className="border-b border-surface-line last:border-b-0">
            <button
              type="button"
              onClick={() => onOpen(c.id)}
              className={`grid min-h-[64px] w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2 text-left text-ui-base text-ink hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:min-h-[52px] ${COLUMNS}`}
            >
              <span className="min-w-0">
                <span className="block break-words font-semibold">{c.name}</span>
                <span className="block text-ui-sm tabular-nums sm:hidden">{perDay(c)} {unit(c, perDay(c))} a day · {onJobs(c)} on jobs</span>
              </span>
              <span className="text-right sm:text-left">
                <span className="block font-semibold">{c.pace.word}</span>
                <span className="block sm:hidden"><ArrowWords card={c} /></span>
              </span>
              <span className="hidden text-right tabular-nums sm:block"><span className="sr-only">A day </span>{perDay(c)}</span>
              <span className="hidden text-right tabular-nums sm:block"><span className="sr-only">Time on jobs </span>{onJobs(c)}</span>
              <span className="hidden text-right sm:block"><ArrowWords card={c} /></span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** One crew, in the same look as a person's month (PersonMonth.tsx). */
export function CrewMonth({ card }: { card: CrewCard }) {
  const max = Math.max(1, ...card.chart.map((m) => m.jobsPerDay ?? 0))
  const { month, pace } = card
  const working = card.basis || card.ownPast ? (
    <details className="mt-1">
      <summary className="flex min-h-[44px] cursor-pointer items-center text-ui-base underline">How this is worked out</summary>
      {card.basis ? <p className="m-0 mt-1 text-ui-base">{card.basis}</p> : null}
      {card.ownPast ? <p className="m-0 mt-1 text-ui-base">{card.ownPast}</p> : null}
    </details>
  ) : null
  return (
    <>
      <Card className="p-4 text-ink sm:p-6">
        {/* The one thing to do first, its working folded, as on a person's card (PersonMonth.tsx). */}
        {card.box ? (
          <div className="rounded-ui border border-surface-line bg-inset p-3 sm:p-4" data-testid="crew-step">
            <h2 className="m-0 text-ui-base font-semibold">{card.box.title}</h2>
            {card.box.lines.map((line) => <p key={line} className="m-0 mt-1 text-ui-section font-semibold">{line}</p>)}
            {working}
          </div>
        ) : null}
        {card.why ? <p className="m-0 mt-3 text-ui-base" data-testid="crew-why">{card.why}</p> : null}
        <h3 className="m-0 mt-4 text-ui-base font-semibold">{month.label}</h3>
        {/* The word, the arrow and the time, then the numbers behind it. */}
        <dl className="m-0 mt-1">
          <div data-testid="crew-pace">
            <dt className="sr-only">For the size of the {card.noun}s</dt>
            <dd className="m-0 flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-ui-section font-semibold">{pace.word}</span>
              <ArrowWords card={card} />
            </dd>
            {pace.time ? <dd className="m-0 mt-1 text-ui-base">{pace.time}</dd> : null}
            {pace.note ? <dd className="m-0 mt-1 text-ui-sm">{pace.note}</dd> : null}
          </div>
        </dl>
        <p className="m-0 mt-3 border-t border-surface-line pt-3 text-ui-base font-semibold" data-testid="crew-month">
          {month.jobs} {unit(card, month.jobs)} finished through yesterday.
        </p>
        <StatTiles
          className="mt-3"
          tiles={[
            { key: 'day', label: `${unit(card, 2).replace(/^./, (x) => x.toUpperCase())} a day`, value: perDay(card) },
            { key: 'on', label: 'Clock time on jobs', value: onJobs(card) },
          ]}
        />
        {card.needsSize ? (
          <div className="mt-3" data-testid="crew-needs-size">
            <p className="m-0 text-ui-base font-semibold">{card.needsSize.text}</p>
            {card.needsSize.places.length ? (
              <details>
                <summary className="min-h-tap cursor-pointer py-3 text-ui-base font-semibold underline">Show which</summary>
                <ul className="m-0 list-disc pl-5 text-ui-base">
                  {card.needsSize.places.map((p) => <li key={p.id} className="break-words">{p.label}</li>)}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}
      </Card>
      <Card className="p-4 text-ink sm:p-6">
        <h2 className="m-0 text-ui-base font-semibold">{unit(card, 2).replace(/^./, (x) => x.toUpperCase())} a day, last {card.chart.length} months</h2>
        <ul aria-label={`${card.name}: ${unit(card, 2)} a day by month`} className="m-0 mt-2 list-none p-0">
          {card.chart.map((m) => (
            <li key={m.key} className="grid grid-cols-[2.5rem_minmax(0,1fr)_2.5rem] items-center gap-x-3 py-1.5">
              <span className="text-ui-base">{m.label}</span>
              <FillBar share={(m.jobsPerDay ?? 0) / max} />
              <span className="text-right text-ui-base font-semibold tabular-nums">{m.jobsPerDay === null ? '—' : oneDecimal(m.jobsPerDay)}</span>
              {m.size ? <span className="col-start-2 col-end-4 text-ui-sm">{m.size}</span> : null}
            </li>
          ))}
        </ul>
        {card.box ? null : working}
        {card.returns ? <p className="m-0 mt-1 text-ui-sm">{card.returns}</p> : null}
        {card.leftOut ? <p className="m-0 mt-1 text-ui-sm">{card.leftOut}</p> : null}
        <p className="m-0 mt-1 text-ui-sm">For coaching only. It does not change pay.</p>
      </Card>
    </>
  )
}

/** Team Coaching → Crews: the list, then one crew's card. Someone with one crew (its lead) goes straight to it. */
export function CrewCoaching({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const [crews, setCrews] = useState<CrewCard[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    setError(null)
    setCrews(null)
    try {
      const res = await fetch('/api/coaching/crews', { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !Array.isArray(data.crews)) throw new Error(data.error || LOAD_FAILED)
      setCrews(data.crews)
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : LOAD_FAILED)
    }
  }, [])
  useEffect(() => { load() }, [load])

  if (error) return <Card className="flex flex-wrap items-center justify-between gap-3 p-4"><p role="alert" className="m-0 text-ui-base font-semibold text-ink">{error}</p><Button variant="secondary" onClick={load}>Try again</Button></Card>
  if (!crews) return <Card className="p-4"><p role="status" className="m-0 text-ui-base text-ink">Working out the crews…</p></Card>
  if (!crews.length) return <p className="py-10 text-center text-ui-base text-ink">No crews to show.</p>
  const open = crews.length === 1 ? crews[0] : crews.find((c) => c.id === openId)
  if (!open) return <CrewList crews={crews} onOpen={onOpen} />
  return (
    <div className="flex flex-col gap-4">
      {crews.length > 1 ? <Button variant="secondary" className="self-start" onClick={() => onOpen(null)}><span aria-hidden="true">←</span> All crews</Button> : null}
      <h2 className="m-0 text-ui-section font-semibold text-ink">{open.name}</h2>
      <CrewMonth card={open} />
    </div>
  )
}
