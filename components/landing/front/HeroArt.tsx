'use client'

/**
 * The opening's sculpted picture, one per trade (public/brand/hero: the base without the gold line, the line on its own, and the
 * finished picture, plus where its stops are). The line draws once when the page loads and when the trade changes; with reduced
 * motion it is simply there, and without JavaScript the finished picture shows. Cleaning, service and roofing have their own
 * regraded pictures (pictures.ts) and drawn marks on top (Marks). WebP only: signed-out visitors are not served .avif (lib/public-paths.ts).
 */
import { useEffect, useState, type CSSProperties } from 'react'
import builder from '@/public/brand/hero/builder-positions.json'
import cleaning from '@/public/brand/hero/cleaning-positions.json'
import lawn from '@/public/brand/hero/lawn-positions.json'
import roofing from '@/public/brand/hero/roofing-positions.json'
import service from '@/public/brand/hero/service-positions.json'
import type { Stop, TradeId } from './copy'
import Marks from './Marks'
import { hero } from './pictures'
import { useCheckedTrade } from './useCheckedTrade'
import s from './front.module.css'

const POSITIONS = { lawn, cleaning, service, builder, roofing }
const WIDE = '(min-width: 960px)'

function Picture({ id, layer, alt, first, className }: { id: TradeId; layer: 'full' | 'no-ribbon'; alt: string; first: boolean; className?: string }) {
  return (
    <picture className={className}>
      <source media={WIDE} srcSet={hero(id, layer, '1920x1500')} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={hero(id, layer, '900x700')} width={900} height={700} alt={alt} loading={first ? 'eager' : 'lazy'} {...(first ? { fetchPriority: 'high' } : {})} />
    </picture>
  )
}

/** How long after the page starts the line (0.3s wait, 2.4s drawing, eased as in front.module.css) reaches this far along. */
function reached(progress: number): number {
  const at = (u: number, a: number, b: number) => 3 * (1 - u) ** 2 * u * a + 3 * (1 - u) * u ** 2 * b + u ** 3
  let lo = 0
  let hi = 1
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2
    if (at(mid, 0, 1) < progress) lo = mid
    else hi = mid
  }
  return 0.3 + 2.4 * at(hi, 0.4, 0.2)
}

/** The gold line, uncovered along its own path. */
function Ribbon({ id, wide }: { id: TradeId; wide: boolean }) {
  const p = POSITIONS[id][wide ? 'desktop' : 'phone']
  const [w, h] = p.size
  const mask = `ribbon-${id}`
  return (
    <svg className={s.ribbon} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width={w} height={h}>
        {[[1.3, 0.25], [1.12, 0.5], [0.96, 1]].map(([wider, opacity]) => (
          <path key={wider} className={s.draw} d={p.ribbon_path} pathLength={1} fill="none" stroke="#fff" strokeOpacity={opacity} strokeWidth={p.reveal_stroke * wider} strokeLinecap="round" />
        ))}
        <rect className={s.drawn} width={w} height={h} fill="#fff" />
      </mask>
      <image href={hero(id, 'ribbon', wide ? '1920x1500' : '900x700')} width={w} height={h} mask={`url(#${mask})`} />
    </svg>
  )
}

export default function HeroArt({ trades }: { trades: { id: TradeId; picture: string; stops: Stop[] }[] }) {
  const id = useCheckedTrade()
  const [wide, setWide] = useState<boolean | null>(null)
  useEffect(() => {
    const mq = window.matchMedia(WIDE)
    const read = () => setWide(mq.matches)
    read()
    mq.addEventListener('change', read)
    return () => mq.removeEventListener('change', read)
  }, [])
  const shown = id && wide !== null ? { id, wide } : null
  return (
    <>
      {trades.map((t, n) => {
        const { desktop, phone } = POSITIONS[t.id]
        const { stop_progress: progress } = POSITIONS[t.id]
        const at = (i: number) => ({
          '--d': `${reached(progress[i]).toFixed(2)}s`,
          '--x': `${(desktop.stops[i][0] / desktop.size[0]) * 100}%`, '--y': `${(desktop.stops[i][1] / desktop.size[1]) * 100}%`,
          '--mx': `${(phone.stops[i][0] / phone.size[0]) * 100}%`, '--my': `${(phone.stops[i][1] / phone.size[1]) * 100}%`,
        }) as CSSProperties
        return (
          <div key={t.id} className={s.art3d} data-art={t.id}>
            <Picture id={t.id} layer="no-ribbon" alt={t.picture} first={n === 0} />
            <noscript>
              <Picture id={t.id} layer="full" alt="" first={false} className={s.finished} />
              <style>{`.${s.stops} i{opacity:1!important}`}</style>
            </noscript>
            <Marks id={t.id} />
            {shown?.id === t.id ? <Ribbon key={t.id} id={t.id} wide={shown.wide} /> : null}
            {/* each number arrives with its coin: the list starts over whenever the line draws again */}
            <ol key={shown?.id === t.id ? 'drawing' : 'waiting'} className={s.stops} data-draw={shown?.id === t.id ? '' : undefined}>
              {t.stops.map((stop, i) => (
                <li key={stop.label} style={at(i)} data-up={stop.up ? '' : undefined} data-phone={stop.phone ? '' : undefined} data-urgent={t.id === 'service' && i === 0 ? '' : undefined}>
                  {/* the service picture's first stop is sculpted as an exclamation mark */}
                  {t.id === 'service' && i === 0 ? null : <i aria-hidden="true">{i + 1}</i>}
                  <span>{stop.label}</span>
                </li>
              ))}
            </ol>
          </div>
        )
      })}
    </>
  )
}
