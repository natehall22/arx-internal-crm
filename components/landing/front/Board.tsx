'use client'

/**
 * The Schedule's Day view, drawn as the app draws it (components/schedule/DispatchDay.tsx: a column per crew with its hours,
 * Not assigned on the right). The sample job starts in Not assigned and moves to its column once, when you reach it.
 * Without JavaScript, or with reduced motion, it is simply in the column.
 */
import { useEffect, useRef, useState } from 'react'
import { crewLoad } from '@/lib/dispatch'
import s from './front.module.css'

export type BoardColumn = { name: string; cards: { time: string; who: string; what: string; hours: number }[] }

const Card = ({ time, who, what, hours }: BoardColumn['cards'][number]) => (
  <>
    <p className={s.cardTime}><b>{time}</b><span>{hours}h</span></p>
    <p><b>{who}</b></p>
    <p>{what}</p>
  </>
)

export default function Board({ columns, unassigned }: { columns: BoardColumn[]; unassigned: { who: string; what: string; hours: number } }) {
  const job = useRef<HTMLLIElement>(null)
  const tray = useRef<HTMLDivElement>(null)
  const [waiting, setWaiting] = useState(false)

  useEffect(() => {
    const el = job.current
    const from = tray.current
    // a phone has no Not assigned box to come from
    if (!el || !from || !window.matchMedia('(min-width: 960px)').matches || !('IntersectionObserver' in window) || !el.animate) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let move: Animation | undefined
    let start: Keyframe
    const io = new IntersectionObserver((entries) => {
      // hidden trades report no size; wait until this board is the one shown and on screen
      for (const e of entries) {
        if (!e.boundingClientRect.width) continue
        if (!move) {
          if (e.intersectionRatio >= 0.9) return io.disconnect() // already being read: leave it
          const a = el.getBoundingClientRect()
          const b = from.getBoundingClientRect()
          start = { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px)` }
          move = el.animate([start, { transform: `${start.transform} scale(1.02)`, boxShadow: '0 18px 40px rgba(20,20,20,.22)', offset: 0.2 }, { transform: 'scale(1.02)', boxShadow: '0 18px 40px rgba(20,20,20,.22)', offset: 0.85 }, { transform: 'none' }], { duration: 1100, delay: 250, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'backwards' })
          move.pause()
          setWaiting(true)
        }
        if (e.isIntersecting && e.intersectionRatio >= 0.9) {
          io.disconnect()
          move.play()
          move.onfinish = () => setWaiting(false)
        }
      }
    }, { threshold: [0, 0.9] })
    io.observe(el)
    return () => {
      io.disconnect()
      move?.cancel()
    }
  }, [])

  const planned = columns.map((c) => crewLoad(c.cards.map((x) => x.hours)))
  const emptied = crewLoad(columns[0].cards.slice(1).map((x) => x.hours))
  return (
    <div className={s.board}>
      <div className={s.lanes}>
        {columns.map((col, i) => {
          const load = i === 0 && waiting ? emptied : planned[i]
          return (
            <section key={col.name} aria-label={col.name} className={s.lane}>
              <h3>{col.name}</h3>
              <p className={s.load}><span>{load.label}</span><span>{load.freeLabel}</span></p>
              <div className={s.bar} aria-hidden="true"><span style={{ width: `${load.pct}%` }} /></div>
              <ul>
                {col.cards.map((c, j) => (
                  <li key={c.who} ref={i === 0 && j === 0 ? job : undefined} className={i === 0 && j === 0 ? `${s.sched} ${s.mine}` : s.sched}>
                    <Card {...c} />
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
      <aside className={s.tray} aria-label="Not assigned">
        <h3>Not assigned <span>({waiting ? 2 : 1})</span></h3>
        <div ref={tray} className={s.traySlot} />
        <div className={s.sched}>
          <p className={s.cardTime}><b>No day yet</b><span>{unassigned.hours}h</span></p>
          <p><b>{unassigned.who}</b></p>
          <p>{unassigned.what}</p>
        </div>
      </aside>
    </div>
  )
}
