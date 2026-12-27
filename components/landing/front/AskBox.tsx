'use client'

import { useState } from 'react'
import s from './front.module.css'
import type { Line } from './copy'

export type Ask = { q: string; a: string; record: { title: string; lines: Line[] } }

/**
 * Example questions for the "connect your own AI" feature; each is something the connector's tools answer (lib/ai-connector).
 * One thing to look at: the question, its answer, and the record the answer came from.
 */
export default function AskBox({ asks }: { asks: Ask[] }) {
  const [i, setI] = useState(0)
  const { q, a, record } = asks[i]
  return (
    <div className={s.ask}>
      <div className={s.askSide}>
        <p className={s.askLabel} data-needs-js>Tap a question</p>
        <div className={s.askList} data-needs-js>
          {asks.map((x, n) => (
            <button key={x.q} type="button" aria-pressed={n === i} onClick={() => setI(n)}>{x.q}</button>
          ))}
        </div>
      </div>
      {/* keyed: each answer fades in */}
      <div className={s.focal} key={i} aria-live="polite">
        <p className={s.question}>{q}</p>
        <p className={s.answer}>{a}</p>
        <div className={s.source}>
          <p>{record.title}</p>
          <dl className={s.lines}>
            {record.lines.map(([k, v, signal]) => (
              <div key={k}>
                <dt>{signal ? <i className={s[signal]} aria-hidden="true" /> : null}{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </div>
  )
}
