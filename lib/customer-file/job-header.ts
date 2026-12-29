'use client'

/**
 * The customer file's header card and the job under it are ONE card on screen. The header (the file's layout) leaves empty
 * slots; the job (the page) draws its chips, buttons and money strip into them, and lists its menu items in the header's
 * More. What the two need to know about each other goes through the small store here.
 */
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

import type { MoreMenuItem } from '@/components/ui/more-menu'

export type HeaderSlot = 'chips' | 'actions' | 'job' | 'quick'

/** The header's slot by name, or null where there is no file header (or it has not been looked for yet). */
export function useHeaderSlot(name: HeaderSlot, on = true): HTMLElement | null {
  const [el, setEl] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => { setEl(on ? document.querySelector<HTMLElement>(`[data-file-slot="${name}"]`) : null) }, [name, on])
  return el
}

type State = {
  /** The job's More items (measure, pause, cancel, delete). */
  items: MoreMenuItem[]
  /** The balance the job's money strip shows; null = no strip (not this person's to see, or not read yet). */
  stripCents: number | null
  /** What the header's Owed button holds: its figure, when it is due, and opening its invoice (null = it opens none). */
  owed: { cents: number; due: string; open: (() => void) | null } | null
}

const EMPTY: State = { items: [], stripCents: null, owed: null }
let state = EMPTY
const watchers = new Set<() => void>()
const watch = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f) } }

export function setJobHeader(patch: Partial<State>): void {
  state = { ...state, ...patch }
  watchers.forEach((f) => f())
}

export function useJobHeader<K extends keyof State>(key: K): State[K] {
  return useSyncExternalStore(watch, () => state[key], () => EMPTY[key])
}
