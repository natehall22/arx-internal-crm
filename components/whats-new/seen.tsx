'use client'

import { useEffect, useState } from 'react'

import { isNewer } from '@/lib/product-updates'

/**
 * The dot on the What's new menu item: an update newer than this person's last visit, remembered in this browser only (no
 * database). Any failure just means no dot.
 */
const SEEN_KEY = 'capitol:whats-new-seen:'
const SEEN_EVENT = 'capitol:whats-new-seen'
const REUSE_MS = 10 * 60 * 1000

type Latest = { user: string; latest: string | null }
// One request per tab every ten minutes, whatever page asks (kept in memory only, so a sign-out reload forgets it).
let cached: { at: number; answer: Promise<Latest | null> } | null = null

function fetchLatest(): Promise<Latest | null> {
  if (!cached || Date.now() - cached.at > REUSE_MS) {
    const answer = Promise.resolve()
      .then(() => fetch('/api/whats-new/latest', { cache: 'no-store' }))
      .then((r) => (r.ok ? (r.json() as Promise<Latest>) : null))
      .catch(() => null)
    cached = { at: Date.now(), answer }
  }
  return cached.answer
}

function readSeen(user: string): string | null {
  try {
    return window.localStorage.getItem(SEEN_KEY + user)
  } catch {
    return null
  }
}

export function useWhatsNewDot(pathname: string | null): boolean {
  const [dot, setDot] = useState(false)
  useEffect(() => {
    let live = true
    const check = () =>
      void fetchLatest().then((a) => {
        if (!live || !a?.user) return
        setDot(isNewer(a.latest, readSeen(a.user)))
      })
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

/** On /whats-new: this person has now seen everything up to `latest`. */
export function MarkWhatsNewSeen({ user, latest }: { user: string; latest: string | null }) {
  useEffect(() => {
    if (!latest) return
    try {
      window.localStorage.setItem(SEEN_KEY + user, latest)
      window.dispatchEvent(new Event(SEEN_EVENT))
    } catch {}
  }, [user, latest])
  return null
}
