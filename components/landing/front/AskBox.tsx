'use client'

import { useEffect, useRef, useState } from 'react'
import s from './front.module.css'

/**
 * Example questions for the "connect your own AI" feature; each is something the connector's tools answer (lib/ai-connector).
 * A question and its answer show from the start. Tapping another types it, then answers; under reduced motion it just shows.
 */
export default function AskBox({ asks }: { asks: { q: string; a: string }[] }) {
  const [i, setI] = useState(0)
  const [typed, setTyped] = useState<number | null>(null)
  const timer = useRef<number>()
  useEffect(() => () => window.clearInterval(timer.current), [])

  const ask = (next: number) => {
    window.clearInterval(timer.current)
    setI(next)
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return setTyped(null)
    let n = 0
    setTyped(0)
    timer.current = window.setInterval(() => {
      n += 1
      setTyped(n)
      if (n >= asks[next].q.length) window.clearInterval(timer.current)
    }, 30)
  }

  const done = typed === null || typed >= asks[i].q.length
  return (
    <div className={s.ask}>
      <div className={s.box}>
        <p className={s.question}>
          <span aria-hidden="true">{asks[i].q.slice(0, typed ?? asks[i].q.length)}</span>
          <span className={s.hidden}>{asks[i].q}</span>
        </p>
        <p className={s.answer} style={{ visibility: done ? 'visible' : 'hidden' }}>{asks[i].a}</p>
      </div>
      <p className={s.askLabel} data-needs-js>Tap a question</p>
      <div className={s.askList} data-needs-js>
        {asks.map((x, n) => (
          <button
            key={x.q}
            type="button"
            aria-pressed={n === i}
            onClick={() => ask(n)}
          >
            {x.q}
          </button>
        ))}
      </div>
    </div>
  )
}
