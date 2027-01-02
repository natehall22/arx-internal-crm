'use client'

/**
 * A person's Sisu page, the ONE one: opened from any name or photo in Sisu. Their photo and number for the period it was
 * opened from, their Day / Week / Month places, the next badge, "You vs them" and their badges. A bottom sheet on a
 * phone. Places and badges load after it opens (/api/sisu/people/[id]).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'

import { AllBadges, BadgeBox, BadgeShelf, RingMedal, type BadgeView } from '@/components/sisu/badges'
import { SisuFace } from '@/components/sisu/look/pieces'
import { Sweeps } from '@/components/sisu/look/sweeps'
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog'
import type { LeaderboardScope } from '@/lib/dashboard-member-scope'
import { toGoWords, type Matchup } from '@/lib/sisu-badges'
import { ordinal } from '@/lib/sisu-contest-rules'
import { BOARD_UNITS, firstName, unitWord, type Unit } from '@/lib/sisu-look'
import type { PeriodKey, PersonPageData } from '@/lib/sisu-person'

/** What the page it was opened from already knows: shown at once, and kept when it is not Day, Week or Month. */
export type PersonFrom = {
  period: PeriodKey | null
  /** "this week", "last month", "in New Year Bash". */
  label: string
  place: number | null
  value: number
  unit: Unit
  matchup?: Matchup | null
}

export type PersonOpen = {
  id: string
  name: string
  photo?: string | null
  from?: PersonFrom | null
  /** Opened from the points board. */
  points?: boolean
  scope?: LeaderboardScope | null
}

const PERIOD_TABS: Array<{ key: PeriodKey; tab: string; words: string }> = [
  { key: 'day', tab: 'Day', words: 'today' },
  { key: 'week', tab: 'Week', words: 'this week' },
  { key: 'month', tab: 'Month', words: 'this month' },
]

export function RepProfileModal({ person, viewerId, onClose }: { person: PersonOpen; viewerId?: string; onClose: () => void }) {
  const [data, setData] = useState<PersonPageData | null>(null)
  const [error, setError] = useState(false)
  const [picked, setPicked] = useState<PeriodKey | null>(person.from ? person.from.period : 'week')
  const [all, setAll] = useState(false)
  const sheetRef = useRef<HTMLDivElement>(null)
  // Each view starts at its top, not where the other was scrolled to.
  useEffect(() => {
    if (sheetRef.current) sheetRef.current.scrollTop = 0
  }, [all])

  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams()
    if (person.scope) query.set('scope', person.scope)
    if (person.points) query.set('metric', 'points')
    const q = query.toString()
    fetch(`/api/sisu/people/${encodeURIComponent(person.id)}${q ? `?${q}` : ''}`, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error('not loaded')
        return res.json()
      })
      .then((json: PersonPageData) => setData(json))
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [person.id, person.points, person.scope])

  const name = data?.person.name ?? person.name
  const isMe = data?.person.isMe ?? person.id === viewerId
  const whose = isMe ? 'you' : name
  const photo = data?.person.photo_url ?? person.photo ?? null
  const from = person.from ?? null
  const period = picked ? data?.periods?.[picked] ?? null : null
  // The loaded period, else what the opening page knew.
  const known = from && from.period === picked ? from : null
  const unit: Unit | null = period && data?.metric ? BOARD_UNITS[data.metric] : known?.unit ?? null
  // Never 'Not on the board yet' over a score the opening page already showed.
  const shown = period && (period.value > 0 || !known?.value) ? period : known
  const words = picked ? PERIOD_TABS.find((p) => p.key === picked)!.words : from?.label ?? ''
  const matchup = period ? period.matchup : known?.matchup ?? null
  const themName = matchup ? firstName(matchup.them.name) : ''
  const next = data?.next?.progress ? { badge: data.next, progress: data.next.progress } : null

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        ref={sheetRef}
        title={name}
        titleClassName="sr-only"
        className="sisu-panel sisu-deep isolate !gap-0 !p-0 max-h-[92dvh] overflow-x-hidden sm:max-w-md"
        onEscapeKeyDown={(e) => {
          if (!all) return
          e.preventDefault()
          setAll(false)
        }}
      >
        <div className="flex min-h-[52px] shrink-0 items-center px-2 pt-1">
          {all ? (
            <button type="button" aria-label="Back" onClick={() => setAll(false)} className="flex h-11 w-11 items-center justify-center rounded-full"><ChevronLeft aria-hidden className="h-8 w-8" /></button>
          ) : (
            <DialogClose aria-label="Close" className="flex h-11 w-11 items-center justify-center rounded-full"><ChevronLeft aria-hidden className="h-8 w-8" /></DialogClose>
          )}
          {all ? <p className="flex-1 pr-11 text-center text-3xl font-extrabold tracking-tight">All badges</p> : null}
        </div>

        {all && data ? (
          <AllBadges badges={data.badges} wins={data.wins} whose={whose} locked={isMe ? data.locked : []} />
        ) : (
          <>
            <div className="relative isolate -mt-9 flex shrink-0 flex-col items-center px-4 pb-4 text-center">
              <Sweeps className="top-0 h-64" />
              <span className="sisu-brushed rounded-full"><SisuFace name={name} photo={photo} size="hero" /></span>
              <p className="mt-2 max-w-full break-words text-4xl font-extrabold leading-tight tracking-tight">{name}</p>
              {shown && unit && shown.value > 0 ? (
                <>
                  <p className="text-xl font-semibold">{shown.place ? `${ordinal(shown.place)} ${words}` : words}</p>
                  <p className="sisu-accent-text text-3xl font-extrabold tracking-tight"><span className="sisu-gold-num text-5xl tabular-nums">{shown.value.toLocaleString('en-US')}</span> {unitWord(unit, shown.value)}</p>
                </>
              ) : shown || (data && !data.periods) ? (
                <p className="text-lg">Not on the board yet</p>
              ) : null}
              {data?.periods ? (
                <div role="group" aria-label="Places" className="mt-3 grid w-full grid-cols-3 divide-x divide-white/30 border-t border-white/30 pt-1">
                  {PERIOD_TABS.map((p) => {
                    const place = data.periods![p.key].place
                    return (
                      <button key={p.key} type="button" aria-pressed={picked === p.key} onClick={() => setPicked(p.key)} className={`min-h-[56px] px-1 py-1 ${picked === p.key ? 'sisu-picked' : ''}`}>
                        <span className="block text-base font-semibold">{p.tab}</span>
                        <span className="sisu-gold-num block text-3xl font-extrabold">{place ? ordinal(place) : '–'}</span>
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>

            {next || matchup ? (
              <div className="sisu-cream keep-light shrink-0 rounded-t-3xl px-4 py-4">
                {next ? (
                  <BadgeBox badge={{ ...next.badge, earned: false } as unknown as BadgeView} whose={whose} progress={next.progress} className="flex w-full items-center gap-4 rounded-ui text-left">
                    <RingMedal badge={next.badge} share={next.progress.have / next.progress.need} className="w-24" />
                    <span className="min-w-0 flex-1 break-words">
                      <span className="block text-base font-semibold">Next badge</span>
                      <span className="block text-2xl font-extrabold leading-tight tracking-tight">{next.badge.name}</span>
                      <span className="block text-base font-semibold">{toGoWords(next.progress)}</span>
                    </span>
                  </BadgeBox>
                ) : null}
                {matchup ? (
                  <section aria-label={`You vs ${themName}`} className={next ? 'mt-3 border-t border-surface-line pt-3' : ''}>
                    <h3 className="text-xl font-extrabold">You vs {themName}</h3>
                    <div className="mt-2 grid grid-cols-2 divide-x divide-surface-line text-center">
                      {/* On your own page the other side is the person ahead; on theirs, it is them. */}
                      <Side label="You" name="You" photo={isMe ? photo : data?.viewerPhoto ?? null} value={matchup.you} />
                      <Side label={themName} name={matchup.them.name} photo={matchup.them.photo ?? (isMe ? null : photo)} value={matchup.them.value} />
                    </div>
                  </section>
                ) : null}
              </div>
            ) : null}

            <div className="shrink-0 px-1 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-4">
              {error ? (
                <p className="text-center text-base">Could not load badges.</p>
              ) : data ? (
                <BadgeShelf badges={data.badges} wins={data.wins} whose={whose} onSeeAll={() => setAll(true)} />
              ) : (
                <p className="text-center text-base">Loading…</p>
              )}
              {data && isMe && data.badges.length < 2 && data.locked.length ? (
                <button type="button" onClick={() => setAll(true)} className="sisu-tab-on mx-auto mt-3 block min-h-[52px] w-full max-w-sm rounded-full px-4 text-xl font-extrabold">Next up</button>
              ) : null}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Side({ label, name, photo, value }: { label: ReactNode; name: string; photo: string | null; value: number }) {
  return (
    <div className="flex min-w-0 flex-col items-center px-2">
      <SisuFace name={name} photo={photo} size="md" />
      <span className="mt-1 max-w-full break-words text-base font-bold">{label}</span>
      <span className="text-5xl font-extrabold leading-none tracking-tight tabular-nums">{value.toLocaleString('en-US')}</span>
    </div>
  )
}

/** `open(person)` for any name or photo, and the page to render once. */
export function usePersonPage(viewerId?: string): [(person: PersonOpen) => void, ReactNode] {
  const [person, setPerson] = useState<PersonOpen | null>(null)
  return [setPerson, person ? <RepProfileModal key={person.id} person={person} viewerId={viewerId} onClose={() => setPerson(null)} /> : null]
}
