'use client'

/**
 * "What is still missing" on a signing or approval page: the button never looks dead. A tap goes to the first missing item,
 * outlines it and says what is needed right beside it (announced to screen readers); a short line by the button says how many
 * are left and takes the customer there. The page decides WHAT is required; this only shows it.
 */
import { useState, type ReactNode } from 'react'

import { CUSTOMER_LINK } from '@/components/customer/ui'

export type Missing = { key: string; label: string; message: string }
type Asked = { key: string; n: number } | null

const domId = (key: string) => `need-${key}`

/** Scroll to an item and focus its box (or the item itself, for a signature pad). */
function goTo(key: string) {
  const el = document.getElementById(domId(key))
  if (!el) return
  el.scrollIntoView?.({ block: 'center' })
  const box = el.querySelector<HTMLElement>('input:not([type=file]), textarea')
  ;(box ?? el).focus({ preventScroll: true })
}

/** `missing` = what the page's own checks still want, in the order they check it. */
export function useMissing(missing: Missing[]) {
  const [asked, setAsked] = useState<Asked>(null)
  return {
    missing,
    ask(m: Missing = missing[0]) {
      if (!m) return
      setAsked((a) => ({ key: m.key, n: (a?.n ?? 0) + 1 }))
      goTo(m.key)
    },
    /** What to show on the item `key`: only after it was asked for, and only while it is still missing. */
    flag(key: string): { message: string; n: number } | null {
      const m = asked?.key === key ? missing.find((x) => x.key === key) : undefined
      return m ? { message: m.message, n: asked!.n } : null
    },
  }
}

/** One required item: the outline and the message live with it. */
export function Need({ name, flag, className = '', children }: { name: string; flag: { message: string; n: number } | null; className?: string; children: ReactNode }) {
  return (
    <div id={domId(name)} tabIndex={-1} className={`scroll-my-24 rounded-lg ${flag ? 'outline outline-2 outline-offset-4 outline-[#9b1c1c]' : 'outline-none'} ${className}`.trim()}>
      {children}
      {flag ? <p key={flag.n} role="alert" className="mt-2 text-base font-semibold text-[#9b1c1c]">{flag.message}</p> : null}
    </div>
  )
}

/** "5 left. Next: your name" / "Last step: your signature", by the button. Nothing when nothing is missing. */
export function MissingHint({ missing, onGo, className = '' }: { missing: Missing[]; onGo: () => void; className?: string }) {
  if (missing.length === 0) return null
  return (
    <button type="button" onClick={onGo} data-testid="missing-hint" className={`${CUSTOMER_LINK} text-left ${className}`.trim()}>
      {missing.length === 1 ? 'Last step: ' : `${missing.length} left. Next: `}{missing[0].label}
    </button>
  )
}
