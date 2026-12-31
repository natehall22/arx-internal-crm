'use client'

/**
 * Sisu badges, one implementation: the medal, the sheet a tap opens (what was done, or what to do), the scroll-through
 * shelf and the "All badges" grid.
 */
import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Lock, X } from 'lucide-react'

import { Sweeps } from '@/components/sisu/look/sweeps'
import { useSisuWords } from '@/components/sisu/words'
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { useOrgTimeZone } from '@/hooks/useOrgFeatures'
import { cn } from '@/lib/cn'
import { formatDate } from '@/lib/format'
import type { BadgeWithEarned } from '@/lib/incentive-metrics'
import { BADGE_GROUPS, MANAGER_GIVES, badgeGroup, badgeRule, isCountedRule, medalSrc, nounFor, toGoWords, type BadgeGroup, type BadgeProgress } from '@/lib/sisu-badges'
import { heatDay } from '@/lib/sisu-heat-input'
import type { ContestWin, LockedBadge, PersonBadge } from '@/lib/sisu-person'

type MedalArt = { icon_key?: string | null; image_url?: string | null }

/** A badge's medal. The company's own badge picture wins, inside a metal ring; otherwise the medal of its icon key. */
export function BadgeMedal({ badge, className = '', dim }: { badge: MedalArt; className?: string; dim?: boolean }) {
  const off = dim ? 'grayscale opacity-70' : ''
  if (badge.image_url) {
    return (
      <span className={`sisu-ring sisu-metal-gold block aspect-[1/1] shrink-0 rounded-full ${off} ${className}`}>
        <img src={badge.image_url} alt="" loading="lazy" className="h-full w-full rounded-full bg-white object-cover object-center" />
      </span>
    )
  }
  return <img src={medalSrc(badge.icon_key)} alt="" loading="lazy" width={384} height={384} className={`block aspect-[1/1] shrink-0 ${off} ${className}`} />
}

/** A medal with a thin gold ring around it showing how far along (0 to 1). */
export function RingMedal({ badge, share, className }: { badge: MedalArt; share: number; className: string }) {
  return (
    <span data-ring={Math.round(share * 100)} className={`relative block aspect-[1/1] shrink-0 ${className}`}>
      <svg aria-hidden="true" viewBox="0 0 100 100" className="absolute inset-0 h-full w-full -rotate-90">
        <circle cx="50" cy="50" r="47" fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="5" />
        {share > 0 ? <circle cx="50" cy="50" r="47" fill="none" stroke="#d5a32f" strokeWidth="5" strokeLinecap="round" pathLength={100} strokeDasharray={`${Math.min(1, share) * 100} 100`} /> : null}
      </svg>
      <BadgeMedal badge={badge} className="absolute inset-[9%] h-[82%] w-[82%]" />
    </span>
  )
}

export type BadgeView = Pick<BadgeWithEarned, 'name' | 'description' | 'icon_key' | 'image_url' | 'criteria_type' | 'criteria_value' | 'earned' | 'awarded_at' | 'by_hand' | 'note'>

/** Every badge on screen is a button that opens its sheet: what was done to earn it, or what to do. */
export function BadgeBox({ badge, whose, progress, wins, className, style, children }: {
  badge: BadgeView
  /** Who earned it ("you" on your own screen). */
  whose: string
  /** How far along, for a badge the app counts and that is still to get. */
  progress?: BadgeProgress | null
  /** The final contests this person won: for the contest-winner badge only. */
  wins?: ContestWin[]
  className: string
  style?: CSSProperties
  children: ReactNode
}) {
  const words = useSisuWords()
  const zone = useOrgTimeZone()
  const day = (iso: string) => formatDate(heatDay(iso, zone))
  const open = !badge.earned
  const byHand = !open && !!badge.by_hand
  const toGo = open && progress ? progress : null
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" aria-label={`About the ${badge.name} badge`} className={cn(className, 'min-h-tap focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent')} style={style}>
          {children}
        </button>
      </DialogTrigger>
      <DialogContent title={badge.name} titleClassName="sr-only" className="sisu-panel sisu-deep !gap-0 !p-0 sm:max-w-sm">
        <div className="relative isolate flex shrink-0 flex-col items-center px-4 pb-5 pt-12 text-center">
          <Sweeps className="top-4 h-full" />
          <DialogClose aria-label="Close" className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded-full"><X aria-hidden className="h-8 w-8" /></DialogClose>
          {toGo ? <RingMedal badge={badge} share={toGo.have / toGo.need} className="sisu-glow w-48" /> : <BadgeMedal badge={badge} dim={open} className={`h-44 w-44 ${open ? '' : 'sisu-glow'}`} />}
          <p className="mt-4 max-w-full break-words text-3xl font-extrabold leading-tight tracking-tight">
            {badge.name}
            {wins && wins.length > 1 ? <span className="sisu-gold-num"> x{wins.length}</span> : null}
          </p>
          <p className="mt-1 max-w-full break-words text-lg">{open ? (toGo ? toGoWords(toGo) : 'Not earned yet') : whose === 'you' ? 'You earned this' : `Earned by ${whose}`}</p>
        </div>
        <div className="sisu-cream keep-light shrink-0 rounded-t-3xl px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-4">
          <p className="text-base font-bold text-amber-800">{open ? 'How to earn it' : 'How it was earned'}</p>
          {byHand ? (
            <>
              <p className="text-xl font-semibold leading-snug">Given by a manager</p>
              {badge.note?.trim() ? <p className="mt-1 break-words text-lg">Note: {badge.note}</p> : null}
              {badge.description?.trim() ? <p className="mt-1 break-words text-base">{badge.description.trim()}</p> : null}
            </>
          ) : (
            <p className="break-words text-xl font-semibold leading-snug">{badgeRule(badge, words)}</p>
          )}
          {open && !isCountedRule(badge) ? <p className="mt-1 text-lg">{MANAGER_GIVES}</p> : null}
          {!open && badge.awarded_at && !wins?.length ? <p className="mt-2 text-lg">{day(badge.awarded_at)}</p> : null}
          {wins?.length ? (
            <ul aria-label="Contests won" className="mt-3 divide-y divide-surface-line border-t border-surface-line">
              {wins.map((w) => (
                <li key={`${w.name}-${w.endsAt}`} className="flex items-baseline justify-between gap-3 py-3 text-base">
                  <span className="min-w-0 break-words">{w.name}</span>
                  <span className="shrink-0 font-bold">{day(w.endsAt)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {toGo ? (
            <div className="mt-4 grid grid-cols-2 divide-x divide-surface-line border-t border-surface-line pt-4 text-center">
              <p><span className="block text-5xl font-bold tabular-nums">{toGo.have.toLocaleString('en-US')}</span><span className="text-base">{nounFor(toGo, toGo.have)} {toGo.when}</span></p>
              <p><span className="block text-5xl font-bold tabular-nums text-amber-800">{(toGo.need - toGo.have).toLocaleString('en-US')}</span><span className="text-base">to go</span></p>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** An earned badge as a card (My Sisu's trophy case). */
export function EarnedTrophyBadge({ badge, whose }: { badge: BadgeWithEarned; whose: string }) {
  const zone = useOrgTimeZone()
  return (
    <BadgeBox
      badge={badge}
      whose={whose}
      className="min-w-0 rounded-2xl border p-3 sm:p-4 flex flex-col items-center gap-2 text-center bg-gradient-to-b from-white to-surface-subtle"
      style={{ borderColor: `${badge.color_hex}66`, boxShadow: `0 0 20px ${badge.color_hex}20` }}
    >
      <BadgeMedal badge={badge} className="h-20 w-20" />
      <span className="w-full text-sm font-bold text-ink leading-tight break-words hyphens-auto line-clamp-3">{badge.name}</span>
      {badge.awarded_at && <span className="text-sm text-amber-800">Earned {formatDate(heatDay(badge.awarded_at, zone))}</span>}
    </BadgeBox>
  )
}

// ─── Shelf and grid ────────────────────────────────────────────────────────────

const asEarned = (b: PersonBadge): BadgeView => ({ ...b.incentive_badges, earned: true, awarded_at: b.awarded_at, by_hand: b.by_hand, note: b.note }) as BadgeView

/** The one badge that carries the contest wins (a person holds each badge once). */
const winnerBadge = (badges: PersonBadge[]) => badges.find((b) => b.incentive_badges.criteria_type === 'spiff_winner')
const suffix = (wins: ContestWin[] | undefined) => (wins && wins.length > 1 ? ` x${wins.length}` : '')

const countWords = (n: number) => `${n} ${n === 1 ? 'badge' : 'badges'}`
const DOTS_UP_TO = 7

/** One big medal in the middle, its neighbors peeking, newest first. Swipe, arrows or arrow keys. */
export function BadgeShelf({ badges, wins, whose, onSeeAll }: { badges: PersonBadge[]; wins: ContestWin[]; whose: string; onSeeAll: () => void }) {
  const zone = useOrgTimeZone()
  const track = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(0)
  const n = badges.length
  const index = Math.min(at, Math.max(0, n - 1))
  const items = () => Array.from(track.current?.querySelectorAll<HTMLElement>('[data-shelf-item]') ?? [])

  const go = (to: number, focus = false) => {
    const next = Math.max(0, Math.min(n - 1, to))
    setAt(next)
    const el = items()[next]
    const box = track.current
    if (!el || !box) return
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    box.scrollTo?.({ left: el.offsetLeft - (box.clientWidth - el.offsetWidth) / 2, behavior: calm ? 'auto' : 'smooth' })
    if (focus) el.querySelector('button')?.focus({ preventScroll: true })
  }
  /** After a swipe, the medal nearest the middle is the one named below. */
  const onScroll = () => {
    const box = track.current
    if (!box || !box.clientWidth) return
    const mid = box.scrollLeft + box.clientWidth / 2
    const far = items().map((el) => Math.abs(el.offsetLeft + el.offsetWidth / 2 - mid))
    if (far.length) setAt(far.indexOf(Math.min(...far)))
  }

  if (!n) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-2 text-center">
        <BadgeMedal badge={{ icon_key: 'medal' }} dim className="h-28 w-28" />
        <p className="text-lg font-bold">No badges yet</p>
      </div>
    )
  }
  const winner = winnerBadge(badges)
  const current = badges[index]
  const arrow = 'sisu-glass absolute top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full disabled:invisible sm:flex'
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <p className="sisu-gold-num text-3xl font-extrabold tracking-tight">{countWords(n)}</p>
      <div className="relative w-full">
        <div
          ref={track}
          role="group"
          aria-label="Badges, newest first"
          onScroll={onScroll}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            e.preventDefault()
            go(index + (e.key === 'ArrowRight' ? 1 : -1), true)
          }}
          className="sisu-shelf relative flex w-full snap-x snap-mandatory items-center overflow-x-auto pb-12 pt-5"
        >
          <span aria-hidden="true" className="w-[23%] shrink-0" />
          {badges.map((b, i) => (
            <div key={b.id} data-shelf-item className={`flex w-[54%] shrink-0 snap-center justify-center ${i === index ? 'relative z-10' : ''}`}>
              <BadgeBox badge={asEarned(b)} whose={whose} wins={b === winner ? wins : undefined} className={`w-full max-w-[13rem] rounded-full motion-safe:transition-transform ${i === index ? '' : 'scale-[0.7] brightness-75'}`}>
                <BadgeMedal badge={b.incentive_badges} className={`sisu-floor h-auto w-full ${i === index ? 'sisu-glow' : ''}`} />
              </BadgeBox>
            </div>
          ))}
          <span aria-hidden="true" className="w-[23%] shrink-0" />
        </div>
        {n > 1 ? (
          <>
            <button type="button" aria-label="Previous badge" disabled={index === 0} onClick={() => go(index - 1)} className={`${arrow} left-1`}><ChevronLeft aria-hidden className="h-6 w-6" /></button>
            <button type="button" aria-label="Next badge" disabled={index === n - 1} onClick={() => go(index + 1)} className={`${arrow} right-1`}><ChevronRight aria-hidden className="h-6 w-6" /></button>
          </>
        ) : null}
      </div>
      <div aria-live="polite" className="-mt-4 max-w-full px-4">
        <p className="break-words text-2xl font-extrabold leading-tight tracking-tight">{current.incentive_badges.name}{current === winner ? suffix(wins) : ''}</p>
        <p className="text-base">{formatDate(heatDay(current.awarded_at, zone))}</p>
      </div>
      {n > DOTS_UP_TO ? (
        <p className="text-base tabular-nums">{index + 1} of {n}</p>
      ) : n > 1 ? (
        <div aria-hidden="true" data-shelf-dots className="flex gap-2 py-1">
          {badges.map((b, i) => <span key={b.id} className={`h-2.5 w-2.5 rounded-full ${i === index ? 'sisu-dot-on' : 'bg-white/45'}`} />)}
        </div>
      ) : null}
      {n > 1 ? <button type="button" onClick={onSeeAll} className="sisu-tab-on mt-1 min-h-[52px] w-full max-w-sm rounded-full px-4 text-xl font-extrabold">See all</button> : null}
    </div>
  )
}

/** Every badge, 3 across. "Next up" (what each takes) is for your own page only: pass `locked`. */
export function AllBadges({ badges, wins, whose, locked }: { badges: PersonBadge[]; wins: ContestWin[]; whose: string; locked: LockedBadge[] }) {
  const zone = useOrgTimeZone()
  const [filter, setFilter] = useState<'All' | BadgeGroup>('All')
  const groups = BADGE_GROUPS.filter((g) => badges.some((b) => badgeGroup(b.incentive_badges.criteria_type) === g))
  const shown = filter === 'All' ? badges : badges.filter((b) => badgeGroup(b.incentive_badges.criteria_type) === filter)
  const winner = winnerBadge(badges)
  return (
    <>
      {groups.length > 1 ? (
        <div role="group" aria-label="Show badges" className="flex shrink-0 flex-wrap justify-center gap-1.5 px-1 pb-3">
          {(['All', ...groups] as const).map((g) => (
            <button key={g} type="button" aria-pressed={filter === g} onClick={() => setFilter(g)} className={`min-h-[44px] min-w-[44px] rounded-full px-2.5 text-base font-bold ${filter === g ? 'sisu-tab-on' : 'sisu-glass'}`}>{g}</button>
          ))}
        </div>
      ) : null}
      <div className="sisu-cream keep-light shrink-0 rounded-t-3xl px-2 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-4">
        {badges.length ? null : <p className="pb-2 text-center text-lg">No badges yet</p>}
        <ul aria-label="All badges" className="grid grid-cols-3 gap-x-2 gap-y-3">
          {shown.map((b) => (
            <li key={b.id} className="min-w-0">
              <BadgeBox badge={asEarned(b)} whose={whose} wins={b === winner ? wins : undefined} className="flex w-full flex-col items-center rounded-ui px-1 text-center">
                <BadgeMedal badge={b.incentive_badges} className="h-20 w-20" />
                <span className="mt-1 w-full break-words text-base font-bold leading-tight">{b.incentive_badges.name}{b === winner ? suffix(wins) : ''}</span>
                <span className="text-sm">{formatDate(heatDay(b.awarded_at, zone))}</span>
              </BadgeBox>
            </li>
          ))}
        </ul>
        {locked.length ? (
          <div className={`px-1 pt-3 ${badges.length ? 'mt-4 border-t border-surface-line' : ''}`}>
            <h3 className="text-lg font-bold">Next up</h3>
            <ul className="mt-2 space-y-2">
              {locked.map((b) => <li key={b.id}><LockedRow badge={b} /></li>)}
            </ul>
          </div>
        ) : null}
      </div>
    </>
  )
}

/** One badge still to get: what it takes; tap for the sheet. */
function LockedRow({ badge }: { badge: LockedBadge }) {
  const words = useSisuWords()
  const view = { ...badge, earned: false } as unknown as BadgeView
  return (
    <BadgeBox badge={view} whose="you" progress={badge.progress} className="flex w-full items-center gap-3 rounded-ui text-left">
      <span className="relative shrink-0">
        <BadgeMedal badge={badge} dim className="h-14 w-14" />
        <Lock aria-hidden className="absolute -bottom-1 -right-1 h-6 w-6 rounded-full border border-gray-500 bg-white p-1 text-ink" />
      </span>
      <span className="min-w-0 flex-1 break-words">
        <span className="block text-base font-bold leading-tight">{badge.name}</span>
        <span className="block text-base">{badgeRule(view, words)}</span>
        {badge.progress ? <span className="block text-base font-semibold">{toGoWords(badge.progress)}</span> : null}
      </span>
    </BadgeBox>
  )
}
