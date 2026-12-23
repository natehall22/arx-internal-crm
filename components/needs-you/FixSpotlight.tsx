'use client'

/**
 * The one "Fix it" highlight (lib/needs-fix.ts). Put it on a record page: with `?fix=<key>` in the address it asks the server
 * what is still wrong, rings every matching `data-fix` element, scrolls to the asked one and focuses it; after each save it asks
 * again, and a spot whose rule now passes says "Fixed" and fades. It marks elements with its own attributes only (never
 * classes, so a re-render cannot wipe them).
 */
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

import { FIX_ISSUES, fixOutcome, isFixKey, type FixKey, type JobFixState } from '@/lib/needs-fix'

export const FIXED_FADE_MS = 3500

const spots = (key: FixKey) => Array.from(document.querySelectorAll<HTMLElement>(`[data-fix~="${key}"]`))
const onScreen = (el: HTMLElement) => el.getClientRects().length > 0

function mark(el: HTMLElement, state: 'open' | 'fixed', text: string) {
  el.setAttribute('data-fix-on', state)
  el.setAttribute('data-fix-label', text)
}
function unmark(el: HTMLElement) {
  for (const a of ['data-fix-on', 'data-fix-label', 'tabindex', 'aria-description']) el.removeAttribute(a)
}

export default function FixSpotlight({ jobId, open }: { jobId: string; /** Opens the page section holding the element, if it has sections. */ open?: (el: HTMLElement) => void }) {
  const router = useRouter()
  const [asked, setAsked] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const openRef = useRef(open)
  openRef.current = open
  const routerRef = useRef(router)
  routerRef.current = router

  useEffect(() => {
    setAsked(new URLSearchParams(window.location.search).get('fix'))
  }, [jobId])

  useEffect(() => {
    if (!isFixKey(asked)) return
    let stopped = false
    let arrived = false
    let moved = false
    let shown: FixKey[] = []
    let stale = false
    // Today (and this page's server data) must not show a fixed item from the router's cache.
    const refresh = () => {
      if (!stale) return
      stale = false
      routerRef.current.refresh()
    }
    const timers: number[] = []
    const later = (fn: () => void, ms: number) => timers.push(window.setTimeout(() => { if (!stopped) fn() }, ms))
    // The person took over: stop pulling the page back to the spot.
    const userMoved = () => { moved = true }
    window.addEventListener('wheel', userMoved, { passive: true })
    window.addEventListener('touchmove', userMoved, { passive: true })
    window.addEventListener('pointerdown', userMoved)

    const paint = (keys: FixKey[]) => {
      const done = new Set<HTMLElement>()
      // The asked-for problem labels a spot it shares with another.
      for (const key of [...keys].sort((a, b) => Number(b === asked) - Number(a === asked))) {
        for (const el of spots(key)) {
          if (done.has(el)) continue
          done.add(el)
          mark(el, 'open', FIX_ISSUES[key].label)
          el.setAttribute('aria-description', `Needs work: ${FIX_ISSUES[key].label}`)
        }
      }
    }
    const go = (focus: boolean) => {
      if (moved) return
      const all = spots(asked)
      if (all[0]) openRef.current?.(all[0])
      later(() => {
        const el = all.find(onScreen)
        if (!el || moved) return
        el.scrollIntoView({ block: 'start' })
        if (focus) {
          el.setAttribute('tabindex', '-1')
          el.focus({ preventScroll: true })
        }
      }, 80)
    }

    const check = async () => {
      let state: JobFixState
      try {
        const res = await window.fetch(`/api/needs-you/fix?job=${encodeURIComponent(jobId)}`, { cache: 'no-store' })
        if (!res.ok) return // not theirs, or a failed read: never "fixed"
        state = (await res.json()) as JobFixState
      } catch {
        return
      }
      if (stopped || !Array.isArray(state?.open)) return
      if (!arrived) {
        arrived = true
        const outcome = fixOutcome(asked, state)
        if (outcome === 'done') setNote('Already done')
        shown = state.open
        paint(shown)
        if (outcome !== 'open') return
        setNote(spots(asked).length ? null : FIX_ISSUES[asked].label)
        // Cards above the spot load after the page: settle on it a few times.
        go(true)
        for (const ms of [600, 1500, 3000]) later(() => { paint(shown); go(ms === 600) }, ms)
        return
      }
      const fixed = shown.filter((k) => !state.open.includes(k))
      shown = state.open
      const still = new Set(shown.flatMap(spots))
      for (const key of fixed) {
        for (const el of spots(key)) {
          if (still.has(el)) continue
          mark(el, 'fixed', 'Fixed')
          later(() => unmark(el), FIXED_FADE_MS)
        }
      }
      paint(shown)
      if (fixed.length) {
        setNote('Fixed')
        // After "Fixed" has been read (a refresh can redraw what is under it), or on leaving if that is sooner.
        stale = true
        later(() => { setNote(null); refresh() }, FIXED_FADE_MS)
      }
    }

    // Every card saves through /api: look again after any successful change.
    const realFetch = window.fetch
    let pending = 0
    const watching: typeof window.fetch = async (input, init) => {
      const res = await realFetch(input, init)
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
      if (!stopped && method !== 'GET' && method !== 'HEAD' && res.ok) {
        window.clearTimeout(pending)
        pending = window.setTimeout(() => void check(), 500)
      }
      return res
    }
    window.fetch = watching
    void check()

    return () => {
      stopped = true
      if (window.fetch === watching) window.fetch = realFetch
      window.clearTimeout(pending)
      timers.forEach((t) => window.clearTimeout(t))
      window.removeEventListener('wheel', userMoved)
      window.removeEventListener('touchmove', userMoved)
      window.removeEventListener('pointerdown', userMoved)
      document.querySelectorAll<HTMLElement>('[data-fix-on]').forEach(unmark)
      refresh()
    }
  }, [asked, jobId])

  return (
    <div role="status" aria-live="polite" className="contents">
      {note ? (
        <p data-testid="fix-note" className="fix-note">
          {note}
        </p>
      ) : null}
    </div>
  )
}
