/** Small pieces of the product, drawn from one trade's sample day (copy.ts). */
import { costLines, type Line, type Trade } from './copy'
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

/** The large card in the opening. */
export function HeroCard({ t }: { t: Trade }) {
  const c = t.card
  return (
    <div className={s.heroCard}>
      <span className={s.sampleMark}>Sample</span>
      {c.tag === 'urgent' ? <p className={s.tag}>Emergency</p> : null}
      <p className={s.cardTitle}>{c.title}</p>
      <p className={s.cardSub}>{c.sub}</p>
      <Lines lines={c.lines} />
      <p className={s.cardFoot}>{c.foot}</p>
    </div>
  )
}

/**
 * A quiet backdrop: two columns of dark tiles drifting upward (CSS transform only), twelve different ones so none shows twice.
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

export function FilePiece({ t }: { t: Trade }) {
  const steps = [['Lead', 'Mon, Mar 1'], [t.visit, 'Wed, Mar 3'], [t.quote, 'Thu, Mar 4'], [t.signed, 'Mon, Mar 8'], ['Scheduled', 'Next'], [t.done, ''], ['Paid', '']]
  return (
    <div className={s.piece}>
      <p className={s.pieceHead}><b>{t.customer}</b><span>{t.number}</span></p>
      <p className={s.next}>{t.nextStep}</p>
      <ol className={s.steps} aria-label="Progress">
        {steps.map(([name, when], i) => (
          <li key={name} className={i < 4 ? s.past : i === 4 ? s.now : ''}>
            <b>{name}</b><span>{when}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

export function WeekPiece({ t }: { t: Trade }) {
  return (
    <div className={s.piece}>
      <p className={s.pieceHead}><b>Tuesday, Mar 16</b><span>Schedule</span></p>
      <ul className={s.day}>
        <li className={s.mine}><span>{t.starts}</span><b>{t.customer}</b><span>{t.work} · {t.who}</span></li>
        {t.day.map(([when, who, what]) => <li key={who}><span>{when}</span><b>{who}</b><span>{what}</span></li>)}
      </ul>
    </div>
  )
}

export function OfficeScreen({ t }: { t: Trade }) {
  return (
    <div className={s.screen}>
      <p className={s.screenTop}>Today</p>
      <p className={s.screenHead}>3 things need you</p>
      <ul className={s.needs}>
        {t.office.map(([who, why, button]) => (
          <li key={who}>
            <span><b>{who}</b>{why}</span>
            <em>{button}</em>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function CrewPhone({ t }: { t: Trade }) {
  const p = t.phone
  return (
    <div className={s.phone}>
      <p className={s.screenTop}>{p.who} · Thu, Mar 11</p>
      {p.urgent ? <p className={s.tag}>Emergency</p> : null}
      <p className={s.screenHead}>{p.where}</p>
      <p>{p.what}</p>
      <p>{p.when}</p>
      <p className={s.pair}><span>Directions</span><span>Call</span></p>
      <p className={s.go}>{p.button}</p>
    </div>
  )
}

export function OwnerScreen({ t }: { t: Trade }) {
  return (
    <div className={s.screen}>
      <p className={s.screenTop}>Job cost, estimated</p>
      <p className={s.screenHead}>{t.customer}</p>
      <Lines lines={costLines(t)} />
    </div>
  )
}
