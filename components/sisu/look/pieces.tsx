'use client'

/**
 * The ONE set of Sisu board pieces, shared by the contest page, contests list, leaderboard and prize store: the banner,
 * a person's photo with its ring, the top three, rank rows, the next-step line, the prize panel and the winner panel.
 * Display only: ranks, values and words about money arrive from the server.
 */
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

import { CountTo } from '@/components/ui/count-to'
import { initialsOf } from '@/lib/team-status'
import { bannerArtUrl, countdownParts, shortName, unitWord, type BannerKey, type Unit } from '@/lib/sisu-look'

export const sisuCard = 'look-card look-plain rounded-card border border-surface-line bg-white shadow-card'

// ─── Banner ────────────────────────────────────────────────────────────────────

/**
 * The banner: the photo art (subject on the right, dark on the left) with light text on it.
 *  - `side`: the art keeps its full height against the right edge and the text sits on the dark left, at every width;
 *  - `stack` (phones): the art on top, the text under it, so neither covers the other; from `lg` up it becomes `side`;
 *  - `behind`: the art fills the box softly behind centered text (the winner).
 * Width and height are set, so nothing jumps as it loads.
 */
export function Hero({ art, layout = 'side', className = '', children, label }: { art: BannerKey; layout?: 'side' | 'stack' | 'behind'; className?: string; children: ReactNode; label?: string }) {
  return (
    <section aria-label={label} className={`sisu-art sisu-${layout} keep-light relative isolate overflow-hidden rounded-card shadow-card ${className}`}>
      <div aria-hidden="true" className="sisu-picture">
        <img
          src={bannerArtUrl(art, 800)}
          srcSet={`${bannerArtUrl(art, 800)} 800w, ${bannerArtUrl(art, 1400)} 1400w`}
          sizes="(min-width: 1024px) 900px, 100vw"
          width={1400}
          height={933}
          loading="lazy"
          decoding="async"
          alt=""
          data-art={art}
        />
      </div>
      {children}
    </section>
  )
}

export function HeroPill({ children, live }: { children: ReactNode; live?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ${live ? 'sisu-live' : 'sisu-glass'}`}>
      {live ? <span aria-hidden="true" className="h-2 w-2 rounded-full bg-white" /> : null}
      {children}
    </span>
  )
}

/** Time left to `until`, as large numbers with small labels. Ticks by the second only inside a short window. */
export function Countdown({ until, seconds, label }: { until: string; seconds?: boolean; label: string }) {
  const [now, setNow] = useState(() => Date.now())
  const ms = Date.parse(until) - now
  const fast = !!seconds && ms < 86_400_000
  useEffect(() => {
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), fast ? 1000 : 20_000)
    return () => clearInterval(t)
  }, [fast, until])
  const parts = countdownParts(ms, !!seconds)
  return (
    <div role="timer" aria-label={`${label} ${parts.map((p) => `${p.n} ${p.label}`).join(' ')}`} className="flex items-start gap-6">
      {parts.map((p) => (
        <div key={p.label} aria-hidden="true" >
          <div suppressHydrationWarning className="text-3xl font-bold leading-none tabular-nums sm:text-4xl">{p.n}</div>
          <div className="text-sm">{p.label}</div>
        </div>
      ))}
    </div>
  )
}

// ─── Person ────────────────────────────────────────────────────────────────────

export type Ring = 'gold' | 'silver' | 'bronze' | 'none'
export const ringFor = (rank: number, value: number): Ring => (value > 0 ? rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : 'none' : 'none')
const FACE = { sm: 'h-12 w-12 text-base', md: 'h-[4.5rem] w-[4.5rem] text-xl sm:h-24 sm:w-24 sm:text-3xl', lg: 'h-24 w-24 text-3xl sm:h-36 sm:w-36 sm:text-4xl', xl: 'h-28 w-28 text-4xl sm:h-40 sm:w-40 sm:text-5xl', hero: 'h-36 w-36 text-5xl sm:h-40 sm:w-40' }

/** Photo, or initials on a quiet dark circle, in a thin ring. The initials stay underneath, so a photo that fails still says who it is. */
export function SisuFace({ name, photo, size = 'sm', ring = 'none' }: { name: string; photo?: string | null; size?: keyof typeof FACE; ring?: Ring }) {
  return (
    <span className={`sisu-ring sisu-metal-${ring} inline-block shrink-0 rounded-full`}>
      <span className={`sisu-face relative flex items-center justify-center overflow-hidden rounded-full font-bold ${FACE[size]}`}>
        <span aria-hidden={photo ? true : undefined}>{initialsOf(name)}</span>
        {photo ? <img loading="lazy" src={photo} alt="" className="absolute inset-0 h-full w-full object-cover" /> : null}
      </span>
    </span>
  )
}

/** A face that opens its person when there is somewhere to go. */
function Tappable({ name, onTap, children }: { name: string; onTap?: () => void; children: ReactNode }) {
  return onTap ? <button type="button" aria-label={`Open ${name}`} onClick={onTap} className="rounded-full">{children}</button> : <>{children}</>
}

// ─── Top three ─────────────────────────────────────────────────────────────────

export type Person = { id: string; name: string; value: number; rank: number; photo?: string | null; isMe?: boolean; note?: string | null }

/** Second place left, first in the middle, third right (read out in rank order). */
const ORDER = ['order-2', 'order-1', 'order-3']

/** The top three on one dark panel: photo in a metal ring, a numbered medallion, name and number. First is larger. */
export function TopThree({ people, unit, onTap, label }: { people: Person[]; unit: Unit; onTap?: (id: string) => void; label: string }) {
  if (!people.length) return null
  return (
    <ol aria-label={label} className="sisu-panel flex flex-1 items-end justify-center gap-2 rounded-card px-2 py-6 sm:gap-4 sm:px-5">
      {people.map((p, i) => {
        const inner = (
          <>
            <SisuFace name={p.name} photo={p.photo} size={p.rank === 1 ? 'lg' : 'md'} ring={ringFor(p.rank, p.value)} />
            <span aria-label={`Place ${p.rank}`} className={`sisu-medallion sisu-metal-${ringFor(p.rank, p.value)} relative -mt-4 flex h-8 w-8 items-center justify-center rounded-full text-base font-black`}>{p.rank}</span>
            <span className="mt-2 line-clamp-2 break-words text-base font-semibold leading-tight">{p.isMe ? 'You' : shortName(p.name)}</span>
            <span className={`mt-1 font-bold leading-none tabular-nums ${p.rank === 1 ? 'text-4xl sm:text-5xl' : 'text-3xl sm:text-4xl'}`}><CountTo value={p.value} /></span>
            <span className="mt-1 text-sm">{unitWord(unit, p.value)}</span>
            {p.note ? <span className="text-sm">{p.note}</span> : null}
          </>
        )
        const cls = 'flex w-full min-w-0 flex-col items-center text-center'
        return (
          <li key={p.id} className={`flex min-w-0 max-w-[11rem] flex-1 ${people.length > 1 ? ORDER[i] : ''}`}>
            {onTap ? <button type="button" onClick={() => onTap(p.id)} className={`${cls} rounded-ui`}>{inner}</button> : <div className={cls}>{inner}</div>}
          </li>
        )
      })}
    </ol>
  )
}

/** Two sides, equal size (rep vs rep, two teams, two people). A tie wears two gold rings; at 0 nobody has one. */
export function Versus({ sides, unit, onTap }: { sides: Person[]; unit: Unit; onTap?: (id: string) => void }) {
  return (
    <ol className="sisu-panel m-3 flex flex-1 items-center justify-center gap-2 rounded-card px-2 py-6 sm:gap-8">
      {sides.map((p, i) => (
        <Fragment key={p.id}>
          {i === 1 ? <li aria-hidden="true" className="sisu-vs mt-9 shrink-0 rounded-full px-2.5 py-1.5 text-base font-black sm:mt-16">VS</li> : null}
          <li className="flex min-w-0 max-w-[14rem] flex-1 flex-col items-center text-center">
            <Tappable name={p.name} onTap={onTap ? () => onTap(p.id) : undefined}>
              <SisuFace name={p.name} photo={p.photo} size="xl" ring={p.value > 0 ? (p.rank === 1 ? 'gold' : 'silver') : 'none'} />
            </Tappable>
            <span className="mt-2 text-4xl font-bold tabular-nums sm:text-5xl"><CountTo value={p.value} /></span>
            <span className="text-base">{unitWord(unit, p.value)}</span>
            <span className="break-words text-lg font-bold leading-tight">{p.isMe ? 'You' : p.name}</span>
            {p.note ? <span className="text-sm">{p.note}</span> : null}
          </li>
        </Fragment>
      ))}
    </ol>
  )
}

// ─── Rows ──────────────────────────────────────────────────────────────────────

/** One line of a board: place, face, name, how far they moved if they did, and the number. */
export function RankRow({ person, detail, up, onTap, showRank = true, arrow, ring, noRank, unit }: { /** Keeps the rank column, empty. */ noRank?: boolean; /** What the number counts, when it isn't the board's own. */ unit?: string; /** A metal ring around the face (second and third). */ ring?: Ring; person: Person; detail?: ReactNode; up?: number | null; onTap?: () => void; showRank?: boolean; /** A chevron, for a row that opens something. */ arrow?: boolean }) {
  const inner = (
    <>
      {showRank ? <span className="w-7 shrink-0 text-center text-base font-semibold tabular-nums text-ink">{noRank ? null : person.rank}</span> : null}
      <SisuFace name={person.name} photo={person.photo} ring={ring} />
      <span className="min-w-0 flex-1">
        <span className="block break-words text-base font-semibold leading-snug text-ink">{person.isMe ? `${person.name} (you)` : person.name}</span>
        {person.note ? <span className="block text-sm text-ink">{person.note}</span> : null}
        {detail ? <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-ink">{detail}</span> : null}
      </span>
      {up && up > 0 ? <span aria-label={`Up ${up}`} className="shrink-0 text-base font-semibold text-emerald-800">up {up}</span> : null}
      <span className="shrink-0 text-2xl font-bold tabular-nums text-ink"><CountTo value={person.value} />{unit ? <span className="ml-1 text-sm font-semibold">{unit}</span> : null}</span>
      {arrow ? <ChevronRight aria-hidden className="h-5 w-5 shrink-0 text-ink" /> : null}
    </>
  )
  const cls = `flex min-h-[68px] w-full items-center gap-3 rounded-ui px-2 py-2 text-left ${person.isMe ? 'sisu-next' : ''}`
  return (
    <li data-rank-key={person.id} className="border-b border-surface-line py-1 last:border-b-0">
      {onTap ? <button type="button" onClick={onTap} className={`${cls} hover:bg-surface-subtle`}>{inner}</button> : <div className={cls}>{inner}</div>}
    </li>
  )
}

export function NextStep({ lead, rest }: { lead: string; rest: string }) {
  return (
    <p role="status" className="sisu-next flex items-center rounded-card border border-theme-accent bg-white px-4 py-3 text-base text-ink">
      <span>
        {lead ? <span className="font-bold">{lead} </span> : null}
        {rest}
      </span>
    </p>
  )
}

// ─── Prize and winner ──────────────────────────────────────────────────────────

/** A prize's photo edge to edge, or a quiet dark tile with its name. `className` sets the size. */
export function PrizeArt({ url, name, className, dim, fade }: { url?: string | null; name: string; className: string; dim?: boolean; /** The photo melts into a dark stage: no square edge. */ fade?: boolean }) {
  if (url) return <img src={url} alt="" loading="lazy" className={`${className} object-cover ${fade ? 'sisu-fade' : ''} ${dim ? 'opacity-50 grayscale' : ''}`} />
  return (
    <div aria-hidden="true" className={`sisu-panel flex items-center justify-center p-3 text-center ${className}`}>
      <span className="line-clamp-5 break-words text-base font-bold leading-snug">{name}</span>
    </div>
  )
}

/** A dark card: the prize photo edge to edge (when there is one), what it is for, and its name. */
export function PrizePanel({ image, eyebrow, title, children, action }: { image?: string | null; eyebrow: string; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="sisu-panel flex min-h-[6rem] items-stretch overflow-hidden rounded-card shadow-card sm:min-h-[8rem]">
      {image ? <img src={image} alt="" loading="lazy" className="w-24 shrink-0 self-stretch object-cover sm:w-32" /> : null}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3 p-4">
        <div className="min-w-[8rem] flex-1">
          <p className="sisu-accent-text text-base">{eyebrow}</p>
          <p className="break-words text-lg font-semibold leading-snug sm:text-xl">{title}</p>
          {children}
        </div>
        {action}
      </div>
    </div>
  )
}

/** The finish: who won, big, with their number, the contest's art softly behind. Also used when nobody scored. */
export function WinnerPanel({ art, kicker, headline, line, winners, onTap }: { art: BannerKey; kicker: string; headline: string; line?: string; winners: Person[]; onTap?: (id: string) => void }) {
  return (
    <Hero art={art} layout="behind" label="Result">
      <div className="flex flex-col items-center gap-2 px-4 py-6 text-center sm:py-10">
        <p className="text-base font-bold">{kicker}</p>
        {winners.length ? (
          <div className={`flex flex-wrap items-end justify-center gap-4 pt-6`}>
            {winners.slice(0, 4).map((w) => (
              <Tappable key={w.id} name={w.name} onTap={onTap ? () => onTap(w.id) : undefined}>
                <SisuFace name={w.name} photo={w.photo} size={winners.length > 2 ? 'lg' : 'xl'} ring="gold" />
              </Tappable>
            ))}
          </div>
        ) : null}
        <h2 className="break-words text-3xl font-black leading-tight sm:text-4xl">{headline}</h2>
        {line ? <p className="text-lg font-semibold">{line}</p> : null}
      </div>
    </Hero>
  )
}
