'use client'

import { useEffect } from 'react'

/** How long the target is held in place while the parts above it are still loading. */
export const HOLD_MS = 3000
const TICK_MS = 100
const TOOK_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

/**
 * A link that names a spot in the file (a section's own URL, or a #hash such as /overview#properties) lands on it; the #hash wins.
 * Parts above load after the first scroll, so the spot is held until the person scrolls, taps or types, or HOLD_MS passes.
 * With no `id`, only a #hash is followed: a plain open stays at the top. A `?fix=` address is left to FixSpotlight after one scroll.
 */
export default function ScrollToSection({ id }: { id?: string }) {
  useEffect(() => {
    let hash = window.location.hash.slice(1)
    try {
      hash = decodeURIComponent(hash)
    } catch {
      hash = '' // a malformed #%E0: ignore it, scroll to the section
    }
    if (!hash && !id) return
    const find = () => (hash ? document.getElementById(hash) : null) ?? (id ? document.getElementById(id) : null)
    // What the page looked like when we last scrolled: the spot's place in the document and the document's height.
    let layout = ''
    let leftAt = 0
    let timer = 0
    let end = 0
    const stop = () => {
      window.clearInterval(timer)
      window.clearTimeout(end)
      TOOK_OVER.forEach((e) => window.removeEventListener(e, stop, true))
    }
    const hold = () => {
      const el = find()
      if (!el) return
      const now = `${Math.round(el.getBoundingClientRect().top + window.scrollY)}/${document.documentElement.scrollHeight}`
      if (now !== layout) {
        el.scrollIntoView({ block: 'start', behavior: 'instant' })
        layout = now
        leftAt = window.scrollY
      } else if (Math.abs(window.scrollY - leftAt) > 2) {
        stop() // nothing moved on the page, yet the view did: the person dragged the scrollbar
      }
    }
    hold()
    if (new URLSearchParams(window.location.search).has('fix')) return
    TOOK_OVER.forEach((e) => window.addEventListener(e, stop, { capture: true, passive: true }))
    timer = window.setInterval(hold, TICK_MS)
    end = window.setTimeout(stop, HOLD_MS)
    return stop
  }, [id])
  return null
}
