'use client'

import { useState } from 'react'
import s from './front.module.css'

/** Example questions for the "connect your own AI" feature. Buttons, not a text box: nothing here looks like you can type. */
const ASKS = [
  { q: 'What needs my attention today?', a: 'Three things: an overdue invoice for Pat Sample, a signed job for Dana Example with no date, and a quote Lee Demo hasn’t answered.' },
  { q: 'What’s on the schedule this week?', a: 'Four jobs. Crew A has Pat Sample on Monday and Dana Example on Tuesday. Crew B has Lee Demo Tuesday and Robin Test Wednesday.' },
  { q: 'Who hasn’t paid us yet?', a: 'One invoice is past due: Pat Sample, $2,400, 12 days. I can open it for you.' },
  { q: 'Add a note: Dana wants the crew after 9.', a: 'Ready to add it to Dana Example’s file. It is saved only when you tap Approve.' },
]

export default function AskBox() {
  const [i, setI] = useState(0)
  return (
    <div className={s.ask}>
      <p className={s.askLabel}>Tap a question to see an example answer</p>
      <div className={s.askList}>
        {ASKS.map((x, n) => (
          <button key={x.q} type="button" aria-pressed={n === i} onClick={() => setI(n)}>
            {x.q}
          </button>
        ))}
      </div>
      <p className={s.answer} aria-live="polite">{ASKS[i].a}</p>
      <p className={s.sample}>Sample data</p>
    </div>
  )
}
