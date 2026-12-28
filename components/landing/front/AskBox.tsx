'use client'

import { useEffect, useRef, useState } from 'react'
import s from './front.module.css'
import type { Line } from './copy'

export type Ask = { q: string; a: string; record: { title: string; lines: Line[] } }

/**
 * Example questions for the "connect your own AI" feature; each is something the connector's tools answer (lib/ai-connector).
 * One thing to look at: the question, its answer, and the record the answer came from. They arrive in that order, once, when the
 * box is reached and again for each question tapped (front.module.css, data-play); a gold line joins the answer to its record.
 * Without JavaScript, or with reduced motion, everything is simply there.
 */
export default function AskBox({ asks }: { asks: Ask[] }) {
  const [i, setI] = useState(0)
  const [play, setPlay] = useState<'wait' | 'go' | undefined>()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = box.current
    if (!el || !('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        // a trade that is not showing has no size: its box waits for its own turn
        if (!e.boundingClientRect.width) continue
        if (e.isIntersecting) {
          setPlay('go')
          return io.disconnect()
        }
        if (e.boundingClientRect.top > 0) setPlay('wait')
      }
    }, { threshold: 0.35 })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  const { q, a, record } = asks[i]
  return (
    <div className={s.ask} ref={box}>
      <div className={s.askSide}>
        <p className={s.askLabel} data-needs-js>Tap a question</p>
        <div className={s.askList} data-needs-js>
          {asks.map((x, n) => (
            <button key={x.q} type="button" aria-pressed={n === i} onClick={() => { setI(n); setPlay((p) => (p ? 'go' : p)) }}>{x.q}</button>
          ))}
        </div>
      </div>
      <div className={s.focal} aria-live="polite">
        {/* keyed: each answer plays from its start */}
        <div key={i} data-play={play}>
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
    </div>
  )
}
