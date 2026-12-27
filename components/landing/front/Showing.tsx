'use client'

import type { MouseEvent } from 'react'
import { TRADES } from './copy'
import s from './front.module.css'

/**
 * The slim line under the top bar once the opening has scrolled away: which trade you are looking at, and a way to change it
 * without going back up. It ticks the opening's radio button (no focus, so the page does not jump).
 */
export default function Showing() {
  const pick = (e: MouseEvent<HTMLButtonElement>, id: string) => {
    const radio = document.getElementById(`t-${id}`) as HTMLInputElement | null
    if (radio) {
      radio.checked = true
      // the opening picture listens for the change (HeroArt)
      radio.dispatchEvent(new Event('change', { bubbles: true }))
    }
    e.currentTarget.closest('details')?.removeAttribute('open')
  }
  return (
    <details className={s.showing}>
      <summary>
        <span>
          Showing: {TRADES.map((t) => <b key={t.id} data-trade={t.id}>{t.label}</b>)}
        </span>
        <u>Change</u>
      </summary>
      <div>
        {TRADES.map((t) => (
          <button key={t.id} type="button" data-id={t.id} onClick={(e) => pick(e, t.id)}>{t.label}</button>
        ))}
      </div>
    </details>
  )
}
