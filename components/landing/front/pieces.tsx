/** Small pieces of the product, drawn from one trade's made-up job (copy.ts). */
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
 * Columns of dark cards drifting upward (CSS transform only; a phone shows one column, a wide screen two or three). The second
 * copy of each column makes the loop seamless and is hidden from screen readers. Stops on hover, on focus, with the pause box,
 * and never starts under reduced motion.
 */
export function Wall({ t, from = 0 }: { t: Trade; from?: number }) {
  return (
    <div className={s.cols}>
      {[0, 1, 2].map((c) => {
        // each column starts somewhere else in the same set, and is long enough to fill a tall screen
        const tiles = Array.from({ length: 6 }, (_, i) => t.tiles[(from + c * 3 + i) % t.tiles.length])
        return (
          <div key={c} className={s.wallCol}>
            {[false, true].map((copy) => (
              <ul key={String(copy)} aria-hidden={copy || c > 0 || undefined}>
                {tiles.map((tile, i) => (
                  <li key={i} className={s.tile}>
                    <b>{tile.title}</b>
                    <Lines lines={tile.lines} />
                  </li>
                ))}
              </ul>
            ))}
          </div>
        )
      })}
    </div>
  )
}

export function FilePiece({ t }: { t: Trade }) {
  return (
    <div className={s.piece}>
      <p className={s.pieceHead}><b>{t.customer}</b><span>{t.number}</span></p>
      <ol className={s.steps} aria-label="Progress">
        {t.steps.map(([name, when], i) => (
          <li key={name} className={i < 4 ? s.past : i === 4 ? s.now : ''}>
            <b>{name}</b><span>{when}</span>
          </li>
        ))}
      </ol>
      <p className={s.next}>{t.nextStep}</p>
    </div>
  )
}

export function WeekPiece({ t }: { t: Trade }) {
  return (
    <div className={s.piece}>
      <p className={s.pieceHead}><b>Tuesday, Mar 16</b><span>Schedule</span></p>
      <ul className={s.day}>
        <li className={s.mine}><span>{t.starts}</span><b>{t.customer}</b><span>{t.work} · {t.crew}</span></li>
        {t.day.map(([when, who, what]) => <li key={who}><span>{when}</span><b>{who}</b><span>{what}</span></li>)}
      </ul>
    </div>
  )
}
