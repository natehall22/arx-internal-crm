'use client'

import { useEffect } from 'react'

import type { FixTarget } from '@/lib/fix-target'

const TRIES = 40 // x 100 ms: the section may still be loading (customer file sections stream in)
const RING = '0 0 0 4px #92400e' // dark amber on white: readable, not light grey
const WASH = '#fef3c7' // light amber; text on it stays dark

/** Is the element on screen (not inside a collapsed section: tailwind `hidden` / `hidden` attribute / display none)? */
function isShown(el: HTMLElement): boolean {
  if (el.closest('.hidden,[hidden]')) return false
  return window.getComputedStyle(el).display !== 'none'
}

/**
 * Arrival from a fix link (lib/fix-target.ts): waits for the anchor to be on screen, scrolls it into view, rings it for a
 * moment and focuses the first control to fix (`[data-fix-field="<field>"]`, else the first `[data-fix-field]`). If the
 * anchor never shows (a card this person is not shown, or a section still closed) it scrolls to `fallbackId` instead, so a
 * link always lands near the thing rather than at the top. Runs once per target. Renders nothing.
 */
export default function FixTargetArrival({ target, fallbackId }: { target: FixTarget; fallbackId?: string }) {
  const { anchor, field } = target
  useEffect(() => {
    let tries = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const scrollTo = (el: Element) => el.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    const attempt = () => {
      const el = document.getElementById(anchor)
      if (el && isShown(el)) {
        scrollTo(el)
        el.setAttribute('data-fix-arrived', 'true')
        el.animate?.(
          [
            { boxShadow: RING, backgroundColor: WASH },
            { boxShadow: RING, backgroundColor: WASH, offset: 0.7 },
            { boxShadow: '0 0 0 0 transparent', backgroundColor: 'transparent' },
          ],
          { duration: 3500, easing: 'ease-out' }
        )
        const control = (field ? el.querySelector(`[data-fix-field="${field}"]`) : null) ?? el.querySelector('[data-fix-field]')
        if (control instanceof HTMLElement && !(control as HTMLInputElement).disabled) control.focus({ preventScroll: true })
        return
      }
      if (++tries < TRIES) {
        timer = setTimeout(attempt, 100)
        return
      }
      const fb = fallbackId ? document.getElementById(fallbackId) : null
      if (fb) scrollTo(fb)
    }
    attempt()
    return () => {
      if (timer) clearTimeout(timer)
    }
  }, [anchor, field, fallbackId])
  return null
}
