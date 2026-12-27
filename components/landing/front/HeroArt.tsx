'use client'

/**
 * The opening's sculpted picture, one per trade (public/brand/hero: the base without the gold line, the line on its own, and the
 * finished picture, plus where its stops are). The line draws once when the page loads and when the trade changes; with reduced
 * motion it is simply there, and without JavaScript the finished picture shows. To swap a picture, copy the new files (same
 * names) over public/brand/hero. WebP only: signed-out visitors are not served .avif (lib/public-paths.ts).
 */
import { useEffect, useState, type CSSProperties } from 'react'
import builder from '@/public/brand/hero/builder-positions.json'
import cleaning from '@/public/brand/hero/cleaning-positions.json'
import lawn from '@/public/brand/hero/lawn-positions.json'
import roofing from '@/public/brand/hero/roofing-positions.json'
import service from '@/public/brand/hero/service-positions.json'
import type { Stop, TradeId } from './copy'
import s from './front.module.css'

const POSITIONS = { lawn, cleaning, service, builder, roofing }
const WIDE = '(min-width: 960px)'
const file = (id: TradeId, layer: 'full' | 'no-ribbon' | 'ribbon', size: '1920x1500' | '900x700') => `/brand/hero/${id}-${layer}-${size}.webp`

function Picture({ id, layer, alt, first, className }: { id: TradeId; layer: 'full' | 'no-ribbon'; alt: string; first: boolean; className?: string }) {
  return (
    <picture className={className}>
      <source media={WIDE} srcSet={file(id, layer, '1920x1500')} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={file(id, layer, '900x700')} width={900} height={700} alt={alt} loading={first ? 'eager' : 'lazy'} {...(first ? { fetchPriority: 'high' } : {})} />
    </picture>
  )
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
      <image href={file(id, 'ribbon', wide ? '1920x1500' : '900x700')} width={w} height={h} mask={`url(#${mask})`} />
    </svg>
  )
}

export default function HeroArt({ trades }: { trades: { id: TradeId; picture: string; stops: Stop[] }[] }) {
  const [shown, setShown] = useState<{ id: string; wide: boolean } | null>(null)
  useEffect(() => {
    const mq = window.matchMedia(WIDE)
    const read = () => setShown({ id: document.querySelector<HTMLInputElement>('input[name="trade"]:checked')?.id.slice(2) ?? 'lawn', wide: mq.matches })
    read()
    document.addEventListener('change', read)
    mq.addEventListener('change', read)
    return () => {
      document.removeEventListener('change', read)
      mq.removeEventListener('change', read)
    }
  }, [])
  return (
    <>
      {trades.map((t, n) => {
        const { desktop, phone } = POSITIONS[t.id]
        const at = (i: number) => ({
          '--x': `${(desktop.stops[i][0] / desktop.size[0]) * 100}%`, '--y': `${(desktop.stops[i][1] / desktop.size[1]) * 100}%`,
          '--mx': `${(phone.stops[i][0] / phone.size[0]) * 100}%`, '--my': `${(phone.stops[i][1] / phone.size[1]) * 100}%`,
        }) as CSSProperties
        return (
          <div key={t.id} className={s.art3d} data-art={t.id}>
            <Picture id={t.id} layer="no-ribbon" alt={t.picture} first={n === 0} />
            <noscript><Picture id={t.id} layer="full" alt="" first={false} className={s.finished} /></noscript>
            {shown?.id === t.id ? <Ribbon key={t.id} id={t.id} wide={shown.wide} /> : null}
            <ol className={s.stops}>
              {t.stops.map((stop, i) => (
                <li key={stop.label} style={at(i)} data-up={stop.up ? '' : undefined} data-phone={stop.phone ? '' : undefined}>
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
