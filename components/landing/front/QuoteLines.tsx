'use client'

/** What was quoted, line by line. On a phone the lines wait behind a button, so the job's story is not a long scroll; without JavaScript they show. */
import { useState, type ReactNode } from 'react'
import s from './front.module.css'

export default function QuoteLines({ title, see, children }: { title: string; see: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={s.quoted} data-lines={open ? 'open' : 'closed'}>
      <h4>{title}</h4>
      <button type="button" data-needs-js aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'See'} {see}</button>
      <ul className={s.scope}>{children}</ul>
    </div>
  )
}
