'use client'

import { useState, type ReactNode } from 'react'
import s from './front.module.css'

/**
 * On a phone, shows one panel at a time behind labelled buttons so the page stays short. Wider screens show every panel:
 * the wrappers take no box there, and every second one is marked so a split card can swap sides.
 */
export default function PhoneTabs({ label, tabs }: { label: string; tabs: { name: string; panel: ReactNode }[] }) {
  const [on, setOn] = useState(0)
  return (
    <>
      <div className={s.tabs} role="group" aria-label={label}>
        {tabs.map((t, i) => (
          <button key={t.name} type="button" aria-pressed={i === on} onClick={() => setOn(i)}>
            {t.name}
          </button>
        ))}
      </div>
      {tabs.map((t, i) => (
        <div key={t.name} className={`${s.pane} ${i === on ? '' : s.paneOff} ${i % 2 ? s.flip : ''}`}>
          {t.panel}
        </div>
      ))}
    </>
  )
}
