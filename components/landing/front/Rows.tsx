'use client'

import { useEffect, useState } from 'react'
import s from './front.module.css'

/** Headline-and-sentence rows: one line each that opens on tap on a phone, all open side by side on anything wider. */
export default function Rows({ items, className }: { items: readonly { title: string; body: string }[]; className: string }) {
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const q = window.matchMedia('(min-width: 640px)')
    const read = () => setWide(q.matches)
    read()
    q.addEventListener('change', read)
    return () => q.removeEventListener('change', read)
  }, [])
  return (
    <ul className={`${s.rows} ${className}`}>
      {items.map((x) => (
        <li key={x.title}>
          <details open={wide || undefined}>
            <summary tabIndex={wide ? -1 : undefined}>
              <h3>{x.title}</h3>
            </summary>
            <p>{x.body}</p>
          </details>
        </li>
      ))}
    </ul>
  )
}
