'use client'

import { useEffect } from 'react'

import type { FixTarget } from '@/lib/fix-target'

const TRIES = 40 // x 100 ms: the section may still be loading (customer file sections stream in)
const RING = '0 0 0 4px #92400e' // dark amber on white: readable, not light grey
const WASH = '#fef3c7' // light amber; text on it stays dark

/** On screen = laid out (not inside a collapsed section / display none). */
function isShown(el: Element): boolean {
  return el.getClientRects().length > 0
}

/**
 * The control to fix: inside the block, else a control elsewhere on the page that names this block (`data-fix-for`), as the
 * phone quick-action buttons do (they sit in their own `lg:hidden` block, not inside the header card). Only a shown one counts.
 */
function findControl(block: Element, anchor: string, field: string | undefined): HTMLElement | null {
  const sel = field ? `[data-fix-field="${field}"]` : '[data-fix-field]'
  const pool = [...Array.from(block.querySelectorAll(sel)), ...Array.from(document.querySelectorAll(`[data-fix-for="${anchor}"]${sel}`))]
  const hit = pool.find((c) => isShown(c) && !(c as HTMLInputElement).disabled)
  return hit instanceof HTMLElement ? hit : null
}

/** Strip ?at / ?field so Refresh and Back do not replay the scroll and focus. */
function stripTargetFromUrl() {
  const url = new URL(window.location.href)
  if (!url.searchParams.has('at') && !url.searchParams.has('field')) return
  url.searchParams.delete('at')
  url.searchParams.delete('field')
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
}

/**
 * Arrival from a fix link (lib/fix-target.ts): waits for the anchor to be on screen, then
 *  - scrolls the CONTROL to the middle of the screen (a block taller than a phone would hide its own control), or, with no
 *    control, the block to the top (the blocks carry scroll-mt for the sticky bar);
 *  - rings the block that holds the control and focuses the control (`[data-fix-field="<field>"]`);
 *  - removes ?at / ?field from the address.
 * If the anchor never shows (a card this person is not shown, or a section still closed) it scrolls to `fallbackId`. Once per
 * target. Renders nothing.
 */
export default function FixTargetArrival({ target, fallbackId }: { target: FixTarget; fallbackId?: string }) {
  const { anchor, field } = target
  useEffect(() => {
    let tries = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const attempt = () => {
      const block = document.getElementById(anchor)
      if (block && isShown(block)) {
        const control = findControl(block, anchor, field)
        if (control) control.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
        else block.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
        const ring = (control?.closest('[data-fix-ring]') as HTMLElement | null) ?? (control && !block.contains(control) ? control : block)
        ring.setAttribute('data-fix-arrived', 'true')
        ring.animate?.(
          [
            { boxShadow: RING, backgroundColor: WASH },
            { boxShadow: RING, backgroundColor: WASH, offset: 0.7 },
            { boxShadow: '0 0 0 0 transparent', backgroundColor: 'transparent' },
          ],
          { duration: 3500, easing: 'ease-out' }
        )
        control?.focus({ preventScroll: true })
        stripTargetFromUrl()
        return
      }
      if (++tries < TRIES) {
        timer = setTimeout(attempt, 100)
        return
      }
      document.getElementById(fallbackId ?? '')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
      stripTargetFromUrl()
    }
    attempt()
    return () => {
      if (timer) clearTimeout(timer)
    }
  }, [anchor, field, fallbackId])
  return null
}
