'use client'

/**
 * A schedule card that may be locked (Day, Week, Month, tray): the lock mark, and the reason shown beside the card when a
 * mouse presses or tries to drag it. A tap or click still opens the card. Lock rules and wording: lib/dispatch.ts.
 */
import { Lock } from 'lucide-react'
import * as React from 'react'
import { createPortal } from 'react-dom'

import { lockLabel } from '@/lib/dispatch'

const HINT_MS = 2500
const DRAG_PX = 5

export function LockMark({ reason, withText = false, className = '' }: { reason: string; withText?: boolean; className?: string }) {
  const label = lockLabel(reason)
  return (
    <span role={withText ? undefined : 'img'} aria-label={withText ? undefined : label} title={label} className={`inline-flex shrink-0 items-center gap-1 text-ui-sm font-semibold text-ink ${className}`}>
      <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      {withText ? label : null}
    </span>
  )
}

/** The card's <article>. `lock` = the reason it can't move (null = an ordinary card: nothing added). */
export function LockableArticle({ lock, className = '', children, ...props }: React.HTMLAttributes<HTMLElement> & { lock: string | null }) {
  const [hint, setHint] = React.useState<{ left: number; top: number } | null>(null)
  const press = React.useRef<{ x: number; y: number } | null>(null)
  const dragged = React.useRef(false)
  React.useEffect(() => {
    if (!hint) return
    const t = window.setTimeout(() => setHint(null), HINT_MS)
    return () => window.clearTimeout(t)
  }, [hint])

  if (!lock) {
    return (
      <article {...props} className={className}>
        {children}
      </article>
    )
  }

  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    // Kept on screen: the hint is at most 224px wide (w-56), and sits above a card at the bottom edge.
    setHint({ left: Math.max(8, Math.min(r.left, window.innerWidth - 232)), top: r.bottom + 56 > window.innerHeight ? Math.max(8, r.top - 48) : r.bottom + 4 })
  }
  return (
    <article
      {...props}
      className={`cursor-not-allowed select-none ${className}`}
      // Mouse only: on a phone a touch is a tap (opens the card) or a scroll.
      onPointerDown={(e) => {
        dragged.current = false
        press.current = null
        if (e.pointerType !== 'mouse' || e.button !== 0) return
        press.current = { x: e.clientX, y: e.clientY }
        if (!(e.target as Element).closest('a, button, input')) show(e.currentTarget)
      }}
      onPointerMove={(e) => {
        const p = press.current
        if (!p || !(e.buttons & 1) || Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_PX) return
        press.current = null
        dragged.current = true
        show(e.currentTarget)
      }}
      // A drag that ends on the card's link is not a click on it.
      onClickCapture={(e) => {
        if (!dragged.current || e.detail === 0) return
        dragged.current = false
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      {children}
      {hint
        ? createPortal(
            <span role="status" style={hint} className="pointer-events-none fixed z-50 w-max max-w-56 rounded-ui border border-surface-line bg-surface px-2 py-1 text-ui-sm font-semibold text-ink shadow-lg">
              {lockLabel(lock)}
            </span>,
            document.body
          )
        : null}
    </article>
  )
}
