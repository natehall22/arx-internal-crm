'use client'

import { useMemo, useRef, useState } from 'react'

import { queueCrewPhotos } from '@/lib/crew-photo-queue'

import { beforeYouRoll } from '@/lib/equipment'
import type { CrewFleetView } from '@/lib/equipment-logs-db'
import { newTapId, useTimeClockQueue } from '@/lib/time-clock-queue'
import { formatTimeInTimezone } from '@/lib/timezone'

const btn = 'inline-flex min-h-[52px] items-center justify-center rounded-lg px-4 text-lg font-semibold'
const input = 'min-h-[48px] w-full rounded-lg border-2 border-[#2c2c2a] bg-white px-3 text-lg text-[#2c2c2a]'

const timeIn = (iso: string, timeZone: string) => formatTimeInTimezone(iso, timeZone)

/**
 * "Before you roll" (Fleet, crew phone): ONE compact card at the top of the day. One summary line, problems only when they exist,
 * one big "All good, let's go" (crew lead) and a small "Something's wrong" (anyone on the crew). After the tap it is one
 * "Ready · 7:02" line. Every tap goes through the page's outbox (works with no signal). Never a price.
 */
export default function BeforeYouRollCard({ token, fleet, loadItems, timeZone, canCheck, onLoadTap }: { token: string; fleet: CrewFleetView; loadItems: number; timeZone: string; canCheck: boolean; onLoadTap: () => void }) {
  const enqueue = useTimeClockQueue((s) => s.enqueue)
  const roll = useMemo(() => beforeYouRoll({ gear: fleet.gear, needed: fleet.needed, loadItems }), [fleet, loadItems])
  const [readyAt, setReadyAt] = useState<string | null>(fleet.checkedAt)
  const [showDue, setShowDue] = useState(false)
  const [readings, setReadings] = useState<Record<string, string>>({})
  const [wrong, setWrong] = useState(false)
  const [sent, setSent] = useState<string | null>(null)
  const url = `/api/crew/day/${token}/fleet`
  const asks = roll.rig.filter((g) => g.asksReading)

  if (roll.rig.length === 0 && roll.problems.length === 0 && roll.reportable.length === 0) return null

  if (wrong) return <ProblemSheet gear={roll.reportable} onCancel={() => setWrong(false)} onSend={(p) => {
    const tapId = newTapId()
    // The picture goes through the crew photo queue (saved on the phone first); its path is fixed by the problem id, so either may land first.
    if (p.photo) void queueCrewPhotos(`fleet-${p.id}`, `${url}/${p.id}/photos`, [p.photo], tapId).catch(() => setSent('The photo didn’t save on this phone. The problem is still sent.'))
    enqueue(url, { action: 'problem', tapId, equipmentId: p.id, canUse: p.canUse, note: p.note, photo: !!p.photo, at: new Date().toISOString() }, undefined, { label: `Problem on ${p.name}` })
    setWrong(false)
    setSent(`Sent to the office: ${p.name}`)
  }} />

  const wrongLink = (
    <button type="button" className="min-h-[44px] shrink-0 whitespace-nowrap px-0 text-base font-semibold text-[#2c2c2a] underline" onClick={() => setWrong(true)} data-testid="fleet-wrong">
      Something’s wrong
    </button>
  )

  if (readyAt || (roll.rig.length === 0 && canCheck)) {
    // Ready (or no rig to check): one line; problems still show, one line each.
    return (
      <section aria-label="Before you roll" className="flex flex-col gap-1 rounded-xl border-2 border-[#2c2c2a] bg-white px-3 py-2 text-[#2c2c2a]" data-testid="fleet-card">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <p className="text-base font-bold" data-testid="fleet-ready">{readyAt ? `✓ Ready · ${timeIn(readyAt, timeZone)}` : roll.summary || 'Your gear'}</p>
          {roll.reportable.length > 0 ? wrongLink : null}
        </div>
        {roll.problems.map((p) => <p key={p.text} className={`text-base font-semibold ${p.tone === 'bad' ? 'text-red-800' : 'text-amber-900'}`}>{p.text}</p>)}
        {fleet.fixed.map((f) => <p key={f} className="text-base">{f}</p>)}
        {sent ? <p role="status" className="text-base font-semibold">{sent}</p> : null}
      </section>
    )
  }

  const loadPart = loadItems > 0 ? `Load: ${loadItems} item${loadItems === 1 ? '' : 's'}` : ''
  const head = roll.summary.replace(loadPart, '').replace(/ · $/, '')
  return (
    <section aria-label="Before you roll" className="flex flex-col gap-1.5 rounded-xl border-2 border-[#2c2c2a] bg-white p-3 text-[#2c2c2a]" data-testid="fleet-card">
      <p className="text-base">
        <span className="font-bold">Before you roll: </span>
        {head}
        {loadPart ? (
          <>
            {head ? ' · ' : ''}
            <button type="button" className="font-semibold underline" onClick={onLoadTap}>{loadPart}</button>
          </>
        ) : null}
      </p>
      {roll.problems.map((p) => <p key={p.text} className={`text-base font-semibold ${p.tone === 'bad' ? 'text-red-800' : 'text-amber-900'}`}>{p.text}</p>)}
      {canCheck && asks.length > 0
        ? asks.map((g) => (
            <label key={g.id} className="flex items-center gap-2 text-base font-semibold">
              <span className="min-w-0 flex-1">{`${g.name} ${g.meter === 'miles' ? 'miles' : 'hours'} (optional)`}</span>
              <input className="min-h-[44px] w-28 shrink-0 rounded-lg border-2 border-[#2c2c2a] bg-white px-2 text-lg text-[#2c2c2a]" inputMode="decimal" autoComplete="off" value={readings[g.id] ?? ''} onChange={(e) => setReadings({ ...readings, [g.id]: e.target.value.replace(/[^0-9.]/g, '') })} aria-label={`${g.name} ${g.meter === 'miles' ? 'odometer' : 'hour meter'} (optional)`} />
            </label>
          ))
        : null}
      {canCheck && roll.rig.length > 0 ? (
        <button
          type="button"
          className={`${btn} look-btn-primary w-full bg-green-800 text-white`}
          data-testid="fleet-all-good"
          onClick={() => {
            const given = Object.fromEntries(Object.entries(readings).filter(([, v]) => v.trim() !== ''))
            enqueue(url, { action: 'all_good', readings: given, at: new Date().toISOString() }, undefined, { label: 'Rig check' })
            setReadyAt(new Date().toISOString())
          }}
        >
          All good, let’s go
        </button>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        {wrongLink}
        {roll.dueSoon.length > 0 ? (
          <button type="button" className="min-h-[44px] px-2 text-base font-semibold text-[#2c2c2a] underline" aria-expanded={showDue} onClick={() => setShowDue(!showDue)}>
            {`Coming due (${roll.dueSoon.length})`}
          </button>
        ) : null}
      </div>
      {showDue ? roll.dueSoon.map((d) => <p key={d} className="text-base">{d}</p>) : null}
      {sent ? <p role="status" className="text-base font-semibold">{sent}</p> : null}
    </section>
  )
}

function ProblemSheet({ gear, onSend, onCancel }: { gear: CrewFleetView['gear']; onSend: (p: { id: string; name: string; canUse: boolean; note: string | null; photo: File | null }) => void; onCancel: () => void }) {
  const [pick, setPick] = useState(gear.length === 1 ? gear[0].id : '')
  const [canUse, setCanUse] = useState<boolean | null>(null)
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<File | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const choice = gear.find((g) => g.id === pick)
  return (
    <section aria-label="Something’s wrong" className="flex flex-col gap-3 rounded-xl border-2 border-red-800 bg-white p-3 text-[#2c2c2a]" data-testid="fleet-problem">
      <p className="text-lg font-bold">What’s wrong?</p>
      <div className="grid grid-cols-2 gap-2">
        {gear.map((g) => (
          <button key={g.id} type="button" aria-pressed={pick === g.id} className={`${btn} border-2 border-[#2c2c2a] ${pick === g.id ? 'bg-[#2c2c2a] text-white' : 'bg-white text-[#2c2c2a]'}`} onClick={() => setPick(g.id)}>
            {g.name}
          </button>
        ))}
      </div>
      <p className="text-base font-semibold">Can it still be used?</p>
      <div className="grid grid-cols-2 gap-2">
        {([[true, 'Yes'], [false, 'No']] as const).map(([v, label]) => (
          <button key={label} type="button" aria-pressed={canUse === v} className={`${btn} border-2 border-[#2c2c2a] ${canUse === v ? 'bg-[#2c2c2a] text-white' : 'bg-white text-[#2c2c2a]'}`} onClick={() => setCanUse(v)}>
            {label}
          </button>
        ))}
      </div>
      <label className="block text-base font-semibold">
        What happened (optional)
        <input className={`${input} mt-1`} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white text-[#2c2c2a]`} onClick={() => fileRef.current?.click()}>
        {photo ? '✓ Photo added' : 'Add a photo (optional)'}
      </button>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden tabIndex={-1} aria-hidden onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white text-[#2c2c2a]`} onClick={onCancel}>Back</button>
        <button type="button" className={`${btn} bg-red-800 text-white disabled:bg-gray-200 disabled:text-[#2c2c2a]`} disabled={!choice || canUse === null} onClick={() => choice && canUse !== null && onSend({ id: choice.id, name: choice.name, canUse, note: note.trim() || null, photo })}>
          Send
        </button>
      </div>
    </section>
  )
}
