'use client'

/** "Your race": the viewer beside the person just ahead (or, for the leader, the one chasing), bars on one shared scale. */
import { SisuFace } from '@/components/sisu/look/pieces'
import { CountTo } from '@/components/ui/count-to'
import { FillBar } from '@/components/ui/fill-bar'
import type { LiveGain } from '@/lib/sisu-live'
import { shortName, type Ranked, type Unit } from '@/lib/sisu-look'
import { agoWords, raceFor } from '@/lib/sisu-race'

type Racer = Ranked & { photo?: string | null }

export function YourRace({ rows, meId, unit, timeLeft, onTap }: { rows: Racer[]; meId: string; unit: Unit; timeLeft?: string | null; onTap?: (id: string) => void }) {
  const race = raceFor(rows, meId, unit)
  if (!race) return null
  const top = Math.max(race.me.value, race.rival.value, 1)
  const side = (p: Racer, label: string) => {
    const inner = (
      <>
        <span className="flex items-center gap-2">
          <SisuFace name={p.name} photo={p.photo} />
          <span className="min-w-0 text-left">
            <span className="block break-words text-base font-semibold leading-tight">{label}</span>
            <span className="block text-4xl font-extrabold leading-none tabular-nums"><CountTo value={p.value} /></span>
          </span>
        </span>
        <FillBar share={p.value / top} className="sisu-track-light mt-2 h-2.5" barClassName="sisu-bar" />
      </>
    )
    const cls = 'block min-h-[44px] w-full min-w-0'
    return onTap ? <button type="button" onClick={() => onTap(p.id)} className={`${cls} rounded-ui`}>{inner}</button> : <div className={cls}>{inner}</div>
  }
  return (
    <section aria-label="Your race">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h2 className="text-xl font-extrabold">Your race</h2>
        {timeLeft ? <span className="text-sm font-semibold">{timeLeft}</span> : null}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-4">
        {side(race.me, 'You')}
        {side(race.rival, shortName(race.rival.name))}
      </div>
      <p role="status" className="mt-3 text-center text-xl font-bold">{race.line}</p>
    </section>
  )
}

/** The newest real gain in this contest. */
export function LiveLine({ gain, asOf, onTap }: { gain: LiveGain; asOf: string; onTap: (id: string) => void }) {
  return (
    <button type="button" onClick={() => onTap(gain.id)} className="flex min-h-[44px] w-full items-center gap-2 rounded-ui text-left text-base font-semibold">
      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-600" />
      <span className="min-w-0 break-words">{gain.name} {gain.did}, {agoWords(gain.at, asOf)}</span>
    </button>
  )
}
