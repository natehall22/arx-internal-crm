'use client'

import { useSyncExternalStore } from 'react'

import type { SectionTab } from '@/lib/customer-file/sections'

// The section the person is working in on the one page (the one near the top of the screen, or the one they just opened).
// The Notes composer reads it so a note typed while in Sales defaults to the sales audience, not whatever the deal's stage is.
let active: SectionTab | null = null
const listeners = new Set<() => void>()

export function setActiveSection(t: SectionTab | null) {
  if (t === active) return
  active = t
  listeners.forEach((l) => l())
}

export function useActiveSection(): SectionTab | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => { listeners.delete(l) }
    },
    () => active,
    () => null
  )
}
