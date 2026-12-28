'use client'

import { useEffect, useState } from 'react'

/**
 * The dot on the What's new menu item: an update this person can open and has not seen. The server answers from a cookie
 * (app/api/whats-new/latest). Any failure, or a browser that keeps no cookies, just means no dot.
 */
const URL = '/api/whats-new/latest'
const SEEN_EVENT = 'capitol:whats-new-seen'
const REUSE_MS = 10 * 60 * 1000

// One request per tab every ten minutes, whatever page asks (kept in memory only, so a sign-out reload forgets it).
let cached: { at: number; answer: Promise<boolean> } | null = null

function fetchUnseen(): Promise<boolean> {
  if (!cached || Date.now() - cached.at > REUSE_MS) {
    const answer = Promise.resolve()
      .then(() => fetch(URL, { cache: 'no-store' }))
      .then((r) => (r.ok ? r.json() : null))
      .then((a) => a?.unseen === true)
      .catch(() => false)
    cached = { at: Date.now(), answer }
  }
  return cached.answer
}

export function useWhatsNewDot(pathname: string | null): boolean {
  const [dot, setDot] = useState(false)
  useEffect(() => {
    let live = true
    const check = () => {
      if (window.navigator.cookieEnabled === false) return setDot(false)
      void fetchUnseen().then((unseen) => { if (live) setDot(unseen) })
    }
    if (pathname !== '/whats-new') check()
    else setDot(false)
    window.addEventListener(SEEN_EVENT, check)
    return () => {
      live = false
      window.removeEventListener(SEEN_EVENT, check)
    }
  }, [pathname])
  return dot
}

export function WhatsNewDot({ show }: { show: boolean }) {
  if (!show) return null
  return (
    <span data-testid="whats-new-dot" className="ml-1.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-amber-400">
      <span className="sr-only">New updates</span>
    </span>
  )
}

/** On /whats-new: opening the page is seeing it. */
export function MarkWhatsNewSeen() {
  useEffect(() => {
    void Promise.resolve()
      .then(() => fetch(URL, { method: 'POST', keepalive: true }))
      .then((r) => {
        if (!r.ok) return
        cached = { at: Date.now(), answer: Promise.resolve(false) }
        window.dispatchEvent(new Event(SEEN_EVENT))
      })
      .catch(() => undefined)
  }, [])
  return null
}
