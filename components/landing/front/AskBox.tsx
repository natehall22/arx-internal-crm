'use client'

import { useEffect, useRef, useState } from 'react'
import s from './front.module.css'

/**
 * Example questions for the "connect your own AI" feature; each is something the connector's tools answer (lib/ai-connector).
 * One types itself, then the next, while on screen. A tap stops it; reduced motion and no JavaScript show a full question.
 */
export default function AskBox({ asks }: { asks: { q: string; a: string }[] }) {
  const [i, setI] = useState(0)
  const [typed, setTyped] = useState<number | null>(null)
  const [auto, setAuto] = useState(true)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!auto || !el || !('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let seen = false
    let n = 0
    let at = 0
    const io = new IntersectionObserver(([e]) => (seen = e.isIntersecting))
    io.observe(el)
    const timer = window.setInterval(() => {
      if (!seen || document.hidden) return
      n += 1
      // a full question rests for about four seconds before the next one starts
      if (n > asks[at].q.length + 80) {
        at = (at + 1) % asks.length
        n = 0
        setI(at)
      }
      setTyped(Math.min(n, asks[at].q.length))
    }, 50)
    return () => {
      io.disconnect()
      window.clearInterval(timer)
    }
  }, [auto, asks])

  const done = typed === null || typed >= asks[i].q.length
  return (
    <div ref={ref} className={s.ask}>
      <p className={s.box}>
        <span aria-hidden="true">{asks[i].q.slice(0, typed ?? asks[i].q.length)}</span>
        <span className={s.hidden}>{asks[i].q}</span>
      </p>
      <p className={s.answer} style={{ visibility: done ? 'visible' : 'hidden' }}>{asks[i].a}</p>
      <p className={s.askLabel}>Tap a question</p>
      <div className={s.askList}>
        {asks.map((x, n) => (
          <button
            key={x.q}
            type="button"
            aria-pressed={n === i}
            onClick={() => {
              setAuto(false)
              setTyped(null)
              setI(n)
            }}
          >
            {x.q}
          </button>
        ))}
      </div>
    </div>
  )
}
