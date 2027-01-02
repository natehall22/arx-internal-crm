'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { formatInTimeZone } from 'date-fns-tz'

import { Hero, HeroPill, SisuFace, sisuCard } from '@/components/sisu/look/pieces'
import { usePersonPage } from '@/components/sisu/RepProfileModal'
import { BOARD_UNITS } from '@/lib/sisu-look'
import { Button, buttonVariants } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { toast } from '@/components/ui/toast'
import type { ContestListItem } from '@/lib/sisu-contests-db'
import { timeRemainingLabel } from '@/lib/incentive-metrics'
import { CONTEST_PHASE_WORDS, contestWhen, phaseNow } from '@/lib/sisu-contest-display'
import { teamCashCeiling } from '@/lib/sisu-cash'

type FormOptions = { canCreate: boolean; canSetCash: boolean; reps: Array<{ id: string; name: string }>; teams: Array<{ id: string; name: string; members?: number }>; timeZone: string }
export type ContestsPayload = { available: boolean; message?: string; contests: ContestListItem[]; form?: FormOptions }

const FORMATS = [
  { id: 'blitz', label: 'Blitz', hint: 'A short window, e.g. 4–7pm today' },
  { id: 'h2h', label: 'Rep vs rep', hint: 'Two people, a day or a week' },
  { id: 'team', label: 'Team vs team', hint: 'Whole teams compete' },
  { id: 'season', label: 'Season', hint: 'Weekly heats feed a champion' },
] as const
const METRICS = [
  { id: 'doors', label: 'Doors' },
  { id: 'contacts', label: 'Contacts' },
  { id: 'set', label: 'Appointments set' },
  { id: 'sat', label: 'Appointments sat' },
  { id: 'sales', label: 'Sales' },
] as const

const input = 'mt-1 block min-h-[44px] w-full rounded-ui border border-surface-line bg-white px-3 text-base text-ink'

type Tier = { place: number; cash: string; points: string; prize: string }

const PHASE_ORDER: Record<ContestListItem['phase'], number> = { live: 0, upcoming: 1, ended: 2, settled: 3, cancelled: 4 }
/** Running contests on top; within a group the server's order (soonest end first), except settled ones: newest first. */
const liveFirst = (list: ContestListItem[]) => list.map((c) => ({ c, phase: phaseNow(c.phase, c.startsAt, c.endsAt) })).sort((a, b) => PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase] || (a.phase === 'settled' ? Date.parse(b.c.endsAt) - Date.parse(a.c.endsAt) : 0))

export default function ContestsClient({ initial }: { initial?: ContestsPayload }) {
  const [data, setData] = useState<ContestsPayload | null>(initial ?? null)
  const [openPerson, personPage] = usePersonPage()
  const onPerson = (c: ContestListItem) => {
    const l = c.leader
    if (!l?.userId || !c.metric) return
    openPerson({ id: l.userId, name: l.name, photo: l.photoUrl, scope: 'national', from: { period: null, label: `in ${c.name}`, place: 1, value: l.value, unit: BOARD_UNITS[c.metric] } })
  }
  const [open, setOpen] = useState(false)
  const load = useCallback(async () => {
    const res = await fetch('/api/sisu/contests', { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (res.ok) setData(json)
    else toast.error(json.error || 'Could not load contests')
  }, [])
  useEffect(() => {
    if (!initial) void load()
  }, [initial, load])

  if (!data) return <p className="p-4 text-base text-ink-muted">Loading…</p>
  if (!data.available) return <p className="rounded-ui border border-amber-200 bg-amber-50 p-4 text-base text-amber-950">{data.message}</p>
  const tz = data.form?.timeZone ?? 'UTC'

  const ordered = liveFirst(data.contests)
  return (
    <div className="space-y-4">
      <PageHeader
        className="pb-0"
        title="Contests"
        subtitle="Blitzes, rep vs rep, team vs team and seasons"
        actions={
          <>
            <Link href="/sisu/store" className={buttonVariants({ variant: 'secondary' })}>Prize store</Link>
            {/* Closing is the quiet button, so "Create contest" in the form stays the main one. */}
            {data.form?.canCreate && open ? <Button variant="secondary" onClick={() => setOpen(false)}>Close</Button> : null}
          </>
        }
        primary={data.form?.canCreate && !open ? <Button onClick={() => setOpen(true)}>New contest</Button> : undefined}
      />
      {open && data.form && <div className="max-w-2xl"><CreateForm form={data.form} onDone={() => { setOpen(false); void load() }} /></div>}
      {ordered.length === 0 ? (
        <div className={`${sisuCard} flex flex-col items-center gap-2 px-4 py-10 text-center`}>
          <p className="text-lg font-bold text-ink">No contests right now.</p>
          <p className="text-base text-ink">The next one shows here.</p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2" aria-label="Contests">
          {ordered.map(({ c, phase }, i) => {
            // The first contest leads, full width. A card left alone on the last row is full width too.
            const big = i === 0 || (i === ordered.length - 1 && i % 2 === 1)
            return (
              <li key={c.id} className={big ? 'md:col-span-2' : ''}>
                <ContestCard c={c} phase={phase} timeZone={tz} big={big} onPerson={onPerson} />
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function ContestCard({ c, phase, timeZone, big, onPerson }: { c: ContestListItem; phase: ContestListItem['phase']; timeZone: string; big: boolean; onPerson: (c: ContestListItem) => void }) {
  return (
    // The whole card opens the contest (a link laid over it); the leader, on top of that link, opens the person.
    <div className={`${sisuCard} relative flex h-full flex-col overflow-hidden hover:border-accent ${big ? 'lg:flex-row' : ''}`}>
      <Link href={`/sisu/contests/${c.id}`} aria-label={c.name} className="absolute inset-0 z-[1] rounded-card" />
      <Hero art={c.banner ?? 'trophy'} layout="stack" className={`!rounded-none !shadow-none ${big ? 'lg:w-3/5' : 'sisu-card-art'}`}>
        <div className={`relative flex flex-col items-start gap-2 p-4 ${big ? 'lg:min-h-[18rem] lg:max-w-[60%] lg:justify-end lg:p-6' : ''}`}>
          <HeroPill live={phase === 'live'}>{phase === 'live' ? `Live · ${timeRemainingLabel(c.endsAt)}` : CONTEST_PHASE_WORDS[phase]}</HeroPill>
          <span className={`break-words font-black leading-tight ${big ? 'text-3xl lg:text-4xl' : 'text-2xl'}`}>{c.name}</span>
        </div>
      </Hero>
      <div className={`flex flex-1 flex-col justify-center gap-2 p-4 ${big ? 'lg:p-6' : ''}`}>
        <span className="text-base font-semibold text-ink">
          {c.formatLabel} · {c.metricLabel} · {c.entrants} in{c.entered ? ' · you’re in' : ''}
        </span>
        <span className="text-base text-ink">{contestWhen(c.startsAt, c.endsAt, timeZone)}</span>
        {c.leader ? (
          <button type="button" onClick={() => onPerson(c)} className="relative z-[2] flex min-h-[44px] items-center gap-3 self-start rounded-ui pt-1 text-left">
            <SisuFace name={c.leader.name} photo={c.leader.photoUrl} ring="gold" />
            <span className="min-w-0 break-words text-lg font-bold text-ink">{phase === 'settled' ? 'Winner' : 'Leader'}: {c.leader.name}, {c.leader.value.toLocaleString('en-US')}</span>
          </button>
        ) : null}
        {c.prize ? (
          <span className="flex items-center gap-3">
            {c.prizeImageUrl ? <img src={c.prizeImageUrl} alt="" loading="lazy" width={56} height={56} className="h-14 w-14 shrink-0 rounded-ui border border-surface-line bg-white object-cover" /> : null}
            <span className="min-w-0 break-words text-base text-ink"><span className="font-bold">1st place:</span> {c.prize}</span>
          </span>
        ) : null}
      </div>
    </div>
  )
}

function CreateForm({ form, onDone }: { form: FormOptions; onDone: () => void }) {
  const today = formatInTimeZone(new Date(), form.timeZone, 'yyyy-MM-dd')
  const [name, setName] = useState('')
  const [format, setFormat] = useState<(typeof FORMATS)[number]['id']>('blitz')
  const [metric, setMetric] = useState<(typeof METRICS)[number]['id']>('doors')
  const [startsAt, setStartsAt] = useState(`${today}T16:00`)
  const [endsAt, setEndsAt] = useState(`${today}T19:00`)
  const [people, setPeople] = useState<string[]>([])
  const [teams, setTeams] = useState<string[]>([])
  const [tiers, setTiers] = useState<Tier[]>([{ place: 1, cash: '', points: '', prize: '' }])
  const [saving, setSaving] = useState(false)
  const formats = FORMATS.filter((f) => f.id !== 'team' || form.teams.length >= 2)

  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id])
  const setTier = (i: number, patch: Partial<Tier>) => setTiers((t) => t.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      const res = await fetch('/api/sisu/contests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          format,
          metric,
          starts_at: startsAt,
          ends_at: endsAt,
          entrant_ids: format === 'team' ? [] : people,
          team_manager_ids: format === 'team' ? teams : [],
          rewards: tiers.map((t) => ({ place: t.place, cash: form.canSetCash ? t.cash : '', points: t.points, prize: t.prize })),
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) return toast.error(json.error || 'Not saved')
      toast(`Contest made · ${json.entrants} in`)
      onDone()
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="look-card space-y-4 rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="New contest">
      <label className="block text-sm font-semibold text-ink">
        Name
        <input className={input} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Friday door blitz" />
      </label>
      <fieldset>
        <legend className="text-sm font-semibold text-ink">Format</legend>
        <div className="mt-1 grid grid-cols-2 gap-2">
          {formats.map((f) => (
            <button key={f.id} type="button" onClick={() => setFormat(f.id)} aria-pressed={format === f.id} className={`look-chip ${format === f.id ? 'look-chip-on ' : ''}min-h-[44px] rounded-ui border px-3 py-2 text-left text-base ${format === f.id ? 'border-brand-700 bg-brand-50 text-ink' : 'border-surface-line bg-white text-ink'}`}>
              <span className="block font-bold">{f.label}</span>
              <span className="block text-sm text-ink-muted">{f.hint}</span>
            </button>
          ))}
        </div>
      </fieldset>
      <label className="block text-sm font-semibold text-ink">
        What counts
        <select className={input} value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)}>
          {METRICS.map((m) => (
            <option key={m.id} value={m.id}>{m.label}</option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-sm font-semibold text-ink">
          Starts
          <input type="datetime-local" className={input} value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
        </label>
        <label className="block text-sm font-semibold text-ink">
          Ends
          <input type="datetime-local" className={input} value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
        </label>
      </div>
      {format === 'team' ? (
        <fieldset>
          <legend className="text-sm font-semibold text-ink">Teams (2 to 6)</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {form.teams.map((t) => (
              <button key={t.id} type="button" aria-pressed={teams.includes(t.id)} onClick={() => toggle(teams, setTeams, t.id)} className={`look-chip ${teams.includes(t.id) ? 'look-chip-on ' : ''}min-h-[44px] rounded-ui border px-3 text-base ${teams.includes(t.id) ? 'border-brand-700 bg-brand-50 font-semibold text-ink' : 'border-surface-line bg-white text-ink'}`}>
                {t.name}
              </button>
            ))}
          </div>
        </fieldset>
      ) : (
        <fieldset>
          <legend className="text-sm font-semibold text-ink">{format === 'h2h' ? 'Pick two people' : 'Who is in (none picked = everyone you can include)'}</legend>
          <div className="mt-1 flex max-h-64 flex-wrap gap-2 overflow-y-auto">
            {form.reps.map((r) => (
              <button key={r.id} type="button" aria-pressed={people.includes(r.id)} onClick={() => toggle(people, setPeople, r.id)} className={`look-chip ${people.includes(r.id) ? 'look-chip-on ' : ''}min-h-[44px] rounded-ui border px-3 text-base ${people.includes(r.id) ? 'border-brand-700 bg-brand-50 font-semibold text-ink' : 'border-surface-line bg-white text-ink'}`}>
                {r.name}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-ink">Rewards</legend>
        {tiers.map((t, i) => (
          <div key={t.place} className="grid grid-cols-2 gap-2 rounded-ui border border-surface-line p-2 sm:grid-cols-4">
            <span className="col-span-2 text-base font-bold text-ink sm:col-span-1">#{t.place}</span>
            {form.canSetCash && (
              <label className="text-sm text-ink">
                Cash ($){format === 'team' ? ' each' : ''}
                <input className={input} inputMode="decimal" value={t.cash} onChange={(e) => setTier(i, { cash: e.target.value })} />
              </label>
            )}
            <label className="text-sm text-ink">
              Points
              <input className={input} inputMode="numeric" value={t.points} onChange={(e) => setTier(i, { points: e.target.value })} />
            </label>
            <label className="col-span-2 text-sm text-ink sm:col-span-1">
              Prize
              <input className={input} value={t.prize} maxLength={80} onChange={(e) => setTier(i, { prize: e.target.value })} />
            </label>
          </div>
        ))}
        {format !== 'h2h' && tiers.length < 5 && (
          <button type="button" onClick={() => setTiers((t) => [...t, { place: t.length + 1, cash: '', points: '', prize: '' }])} className="look-btn-secondary min-h-[44px] rounded-ui border border-surface-line bg-white px-3 text-base font-semibold text-ink">
            Add a place
          </button>
        )}
        {format === 'team' && form.canSetCash && tiers.some((t) => Number(t.cash) > 0) && (
          <p className="text-sm font-semibold text-ink">
            Team cash is per member who counts: up to ${teamCashCeiling(tiers.map((t) => ({ cash: Number(t.cash) || 0 })), form.teams.filter((t) => teams.includes(t.id)).map((t) => t.members ?? 0)).toLocaleString('en-US')} if every member of the biggest team counts.
          </p>
        )}
        <p className="text-sm text-ink-muted">Ties share the place: points and prizes go to each, cash is split. A count of 0 never wins.{form.canSetCash ? ' Cash goes on payroll as a pending bonus for the owner to approve.' : ''}</p>
      </fieldset>
      <Button onClick={save} loading={saving} className="w-full">
        {saving ? 'Saving…' : 'Create contest'}
      </Button>
    </section>
  )
}
