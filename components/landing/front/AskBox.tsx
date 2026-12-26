'use client'

import { useState } from 'react'
import { JOB } from './copy'
import s from './front.module.css'

/** Example questions for the "connect your own AI" feature. Buttons, not a text box: nothing here looks like you can type. */
const ASKS = [
  { q: 'What needs my attention today?', a: `One thing: ${JOB.name}’s crew is booked for ${JOB.installDay}, and the materials aren’t ordered.` },
  { q: 'When is the Whitfield install?', a: `${JOB.installDay} at 7:00 AM, Crew A, ${JOB.street}.` },
  { q: 'What does she still owe?', a: `${JOB.balance}. She paid a ${JOB.deposit} deposit on March 5 on a ${JOB.price} job.` },
  { q: 'Add a note: call before you arrive.', a: `Ready to add it to ${JOB.name}’s file. It is saved only when you tap Approve.` },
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
    </div>
  )
}
