/** Small pieces of the product, drawn from one trade's sample day (copy.ts). */
import type { Line, Trade } from './copy'
import s from './front.module.css'

export function Lines({ lines }: { lines: Line[] }) {
  return (
    <dl className={s.lines}>
      {lines.map(([k, v, tone], i) => (
        <div key={i}>
          <dt>{tone ? <i className={s[tone]} aria-hidden="true" /> : null}{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * The "ask" section's wall: two columns of dark tiles (one on a phone) drifting upward (CSS transform only), twelve different ones.
 * Decoration only (hidden from screen readers). Stops with the pause button, and never starts under reduced motion.
 */
export function Wall({ t }: { t: Trade }) {
  return (
    <div className={s.cols} aria-hidden="true">
      {[0, 1].map((c) => (
        <div key={c} className={s.wallCol}>
          {[0, 1].map((copy) => (
            <ul key={copy}>
              {t.tiles.slice(c * 6, c * 6 + 6).map((tile) => (
                <li key={tile.title} className={s.tile}>
                  <b>{tile.title}</b>
                  <Lines lines={tile.lines} />
                </li>
              ))}
            </ul>
          ))}
        </div>
      ))}
    </div>
  )
}

