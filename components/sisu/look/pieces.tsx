'use client'

/**
 * The ONE set of Sisu board pieces, shared by the contest page, contests list, leaderboard and prize store: the banner,
 * a person's photo with its ring, the top three, rank rows, the next-step line, the prize panel and the winner panel.
 * Display only: ranks, values and words about money arrive from the server.
 */
import { Fragment, useEffect, useState, type ReactNode } from 'react'

import { Trophy } from '@/components/sisu/look/Trophy'
import { CountTo } from '@/components/ui/count-to'
import { FillBar } from '@/components/ui/fill-bar'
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

/** Time left to `until`, in boxes. Ticks by the second only inside a short window. */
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
    <div role="timer" aria-label={`${label} ${parts.map((p) => `${p.n} ${p.label}`).join(' ')}`} className="flex items-center gap-2">
      {parts.map((p) => (
        <div key={p.label} aria-hidden="true" className="sisu-glass min-w-[3.5rem] rounded-ui px-2 py-1.5 text-center sm:min-w-[4.5rem] sm:py-2">
          <div suppressHydrationWarning className="text-2xl font-black leading-none tabular-nums sm:text-3xl">{p.n}</div>
          <div className="text-sm">{p.label}</div>
        </div>
      ))}
    </div>
  )
}

// ─── Person ────────────────────────────────────────────────────────────────────

export type Ring = 'gold' | 'silver' | 'bronze' | 'none'
export const ringFor = (rank: number, value: number): Ring => (value > 0 ? rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : 'none' : 'none')
const FACE = { sm: 'h-11 w-11 text-base', md: 'h-16 w-16 text-xl sm:h-24 sm:w-24 sm:text-3xl', lg: 'h-20 w-20 text-2xl sm:h-28 sm:w-28 sm:text-4xl', xl: 'h-28 w-28 text-4xl sm:h-40 sm:w-40 sm:text-5xl' }

/** Photo, or initials on the company's dark color. The initials stay underneath, so a photo that fails still says who it is. */
export function SisuFace({ name, photo, size = 'sm', ring = 'none', crown }: { name: string; photo?: string | null; size?: keyof typeof FACE; ring?: Ring; crown?: boolean }) {
  return (
    <span className="relative inline-block shrink-0">
      {crown ? (
        <svg aria-hidden="true" viewBox="0 0 48 30" className="absolute -top-5 left-1/2 h-6 w-10 -translate-x-1/2">
          <path d="M4 28L1 6l13 10L24 1l10 15L47 6l-3 22z" fill="#f2c94c" stroke="#8a6a12" strokeWidth="1.500" strokeLinejoin="round" />
        </svg>
      ) : null}
      <span className={`sisu-face sisu-ring-${ring} relative flex items-center justify-center overflow-hidden rounded-full font-bold ${FACE[size]}`}>
        <span aria-hidden={photo ? true : undefined}>{initialsOf(name)}</span>
        {photo ? <img loading="lazy" src={photo} alt="" className="absolute inset-0 h-full w-full object-cover" /> : null}
      </span>
    </span>
  )
}

// ─── Top three ─────────────────────────────────────────────────────────────────

export type Person = { id: string; name: string; value: number; rank: number; photo?: string | null; isMe?: boolean; note?: string | null }

const BLOCK: Record<number, string> = { 1: 'medal-gold h-14 sm:h-20', 2: 'medal-silver h-10 sm:h-14', 3: 'medal-bronze h-7 sm:h-10' }
/** Second place left, first in the middle, third right (read out in rank order). */
const ORDER = ['order-2', 'order-1', 'order-3']

export function TopThree({ people, unit, onTap, label }: { people: Person[]; unit: Unit; onTap?: (id: string) => void; label: string }) {
  if (!people.length) return null
  return (
    <ol aria-label={label} className="flex items-end justify-center gap-2 px-3 pt-8 sm:gap-4 sm:px-5">
      {people.map((p, i) => {
        const inner = (
          <>
            <SisuFace name={p.name} photo={p.photo} size={p.rank === 1 ? 'lg' : 'md'} ring={ringFor(p.rank, p.value)} crown={p.rank === 1} />
            <span className="mt-2 line-clamp-2 break-words text-base font-bold leading-tight text-ink">{p.isMe ? 'You' : shortName(p.name)}</span>
            <span className="text-base text-ink"><span className="text-2xl font-black tabular-nums"><CountTo value={p.value} /></span> {unitWord(unit, p.value)}</span>
            {p.note ? <span className="text-sm text-ink">{p.note}</span> : null}
            <span aria-label={`Place ${p.rank}`} className={`mt-2 flex w-full items-center justify-center rounded-t-ui text-2xl font-black ${BLOCK[p.rank]}`}>{p.rank}</span>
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
export function Versus({ sides, unit }: { sides: Person[]; unit: Unit }) {
  return (
    <ol className="flex items-start justify-center gap-2 px-3 py-6 sm:gap-8">
      {sides.map((p, i) => (
        <Fragment key={p.id}>
          {i === 1 ? <li aria-hidden="true" className="sisu-vs mt-9 shrink-0 rounded-full px-2.5 py-1.5 text-base font-black sm:mt-16">VS</li> : null}
          <li className="flex min-w-0 max-w-[14rem] flex-1 flex-col items-center text-center">
            <SisuFace name={p.name} photo={p.photo} size="xl" ring={p.value > 0 ? (p.rank === 1 ? 'gold' : 'silver') : 'none'} />
            <span className="mt-2 text-4xl font-black tabular-nums text-ink sm:text-5xl"><CountTo value={p.value} /></span>
            <span className="text-base text-ink">{unitWord(unit, p.value)}</span>
            <span className="break-words text-lg font-bold leading-tight text-ink">{p.isMe ? 'You' : p.name}</span>
            {p.note ? <span className="text-sm text-ink">{p.note}</span> : null}
          </li>
        </Fragment>
      ))}
    </ol>
  )
}

// ─── Rows ──────────────────────────────────────────────────────────────────────

/** One line of a board: place, face, name, a bar against the leader (only once there is something to show) and the number. */
export function RankRow({ person, share, detail, up, onTap, showRank = true }: { person: Person; /** 0..1 against the leader; 0 = no bar. */ share: number; detail?: ReactNode; up?: number | null; onTap?: () => void; showRank?: boolean }) {
  const ring = ringFor(person.rank, person.value)
  const inner = (
    <>
      {showRank ? <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-base font-black text-ink ${ring === 'none' ? '' : `medal-${ring}`}`}>{person.rank}</span> : null}
      <SisuFace name={person.name} photo={person.photo} />
      <span className="min-w-0 flex-1">
        <span className="block break-words text-base font-bold leading-snug text-ink">{person.isMe ? `${person.name} (you)` : person.name}</span>
        {person.note ? <span className="block text-sm text-ink">{person.note}</span> : null}
        {share > 0 ? <FillBar share={share} className="mt-1 h-2 w-full" barClassName="bg-theme-accent-fill" /> : null}
        {detail ? <span className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-ink">{detail}</span> : null}
      </span>
      {up && up > 0 ? <span aria-label={`Up ${up}`} className="shrink-0 text-sm font-bold text-emerald-800">▲ {up}</span> : null}
      <span className="shrink-0 text-2xl font-black tabular-nums text-ink"><CountTo value={person.value} /></span>
    </>
  )
  const cls = `flex min-h-[60px] w-full items-center gap-3 rounded-ui px-2 py-2 text-left ${person.isMe ? 'sisu-next' : ''}`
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

/** A prize's photo, or the trophy on a soft ground when there is none. `className` sets the size. */
export function PrizeArt({ url, className, dim }: { url?: string | null; className: string; dim?: boolean }) {
  if (url) return <img src={url} alt="" loading="lazy" className={`${className} bg-white object-cover ${dim ? 'opacity-50 grayscale' : ''}`} />
  return (
    <div aria-hidden="true" className={`sisu-plinth flex items-center justify-center ${className} ${dim ? 'opacity-50 grayscale' : ''}`}>
      <Trophy className="h-4/5 w-4/5" />
    </div>
  )
}

export function PrizePanel({ image, eyebrow, title, children, action }: { image?: string | null; eyebrow: string; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`${sisuCard} flex flex-wrap items-center gap-3 p-3`}>
      <PrizeArt url={image} className="h-20 w-20 shrink-0 rounded-ui" />
      <div className="min-w-[9rem] flex-1">
        <p className="text-sm font-bold text-ink">{eyebrow}</p>
        <p className="break-words text-lg font-bold leading-snug text-ink">{title}</p>
        {children}
      </div>
      {action}
    </div>
  )
}

/** The finish: who won, big, with their number, the contest's art softly behind. Also used when nobody scored. */
export function WinnerPanel({ art, kicker, headline, line, winners }: { art: BannerKey; kicker: string; headline: string; line?: string; winners: Person[] }) {
  return (
    <Hero art={art} layout="behind" label="Result">
      <div className="flex flex-col items-center gap-2 px-4 py-6 text-center sm:py-10">
        <p className="text-base font-bold">{kicker}</p>
        {winners.length ? (
          <div className={`flex flex-wrap items-end justify-center gap-4 pt-6`}>
            {winners.slice(0, 4).map((w) => <SisuFace key={w.id} name={w.name} photo={w.photo} size={winners.length > 2 ? 'lg' : 'xl'} ring="gold" crown />)}
          </div>
        ) : null}
        <h2 className="break-words text-3xl font-black leading-tight sm:text-4xl">{headline}</h2>
        {line ? <p className="text-lg font-semibold">{line}</p> : null}
      </div>
    </Hero>
  )
}
