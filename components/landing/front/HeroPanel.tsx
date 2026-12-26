/**
 * The opening's right panel: a full-bleed picture, SVG labels on it, one small card on top. No picture for a trade yet = its drawing.
 * To give a trade its picture, add it to PICTURES: the image fills the panel (cropped like `object-fit: cover`) and the labels,
 * placed in the image's own pixels, stay on the same spot of it.
 */
import type { Trade, TradeId } from './copy'
import Drawing from './Drawing'
import { Lines } from './pieces'
import s from './front.module.css'

export type HeroPicture = { src: string; width: number; height: number; alt: string; labels: { x: number; y: number; text: string }[] }
export const PICTURES: Partial<Record<TradeId, HeroPicture>> = {}

export default function HeroPanel({ t, picture = PICTURES[t.id] }: { t: Trade; picture?: HeroPicture }) {
  const c = t.card
  return (
    <div className={picture ? `${s.panel} ${s.hasPicture}` : s.panel}>
      {picture ? (
        <svg className={s.scene} viewBox={`0 0 ${picture.width} ${picture.height}`} preserveAspectRatio="xMidYMid slice" role="img" aria-label={picture.alt}>
          <image href={picture.src} width={picture.width} height={picture.height} />
          {picture.labels.map((l) => (
            <text key={l.text} className={s.sceneLabel} x={l.x} y={l.y}>{l.text}</text>
          ))}
        </svg>
      ) : (
        <div className={s.art}><Drawing id={t.id} /></div>
      )}
      <div className={s.heroCard}>
        <div className={s.panelHead}>
          <p className={s.cardTitle}>{c.title}</p>
          <p className={s.cardSub}>{c.sub}</p>
        </div>
        <Lines lines={c.lines} />
      </div>
      <p className={s.sample}>Sample data</p>
    </div>
  )
}
