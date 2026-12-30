'use client'

/**
 * The one "Fix it" highlight (lib/needs-fix.ts, lib/needs-target.ts). With `?fix=` in the address it opens and scrolls to the
 * asked `data-fix` element as soon as it is on the page, asks the server what is still wrong, and only then rings the matching
 * elements and focuses the asked one; after each save it asks again, and a spot whose rule now passes says "Fixed" and fades. It marks elements with its own attributes only (never
 * classes, so a re-render cannot wipe them). No page keeps a copy: a page only puts `data-fix` on the right element.
 */
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

import { FIX_ISSUES, fixOutcome, isFixKey, type FixKey, type JobFixState } from '@/lib/needs-fix'
import { rowSpotLabel } from '@/lib/needs-target'

export const FIXED_FADE_MS = 3500

const esc = (v: string) => v.replace(/["\\]/g, '\\$&')
const spots = (token: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-fix~="${esc(token)}"]`))
/** Where a job spot with nothing left to ring still goes: the card that held it (`data-fix-home`). */
const homes = (token: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-fix-home~="${esc(token)}"]`))
const onScreen = (el: HTMLElement) => el.getClientRects().length > 0
/** A page with sections or tabs opens the one holding the element (the job page listens). */
export const FIX_OPEN_EVENT = 'fix-open'

function mark(el: HTMLElement, state: 'open' | 'fixed', text: string, spot = false) {
  // A plain pointer gets a thin ring only (app/globals.css).
  if (spot) el.setAttribute('data-fix-spot', '')
  if (el.getAttribute('data-fix-on') === state && el.getAttribute('data-fix-label') === text) return
  el.setAttribute('data-fix-on', state)
  el.setAttribute('data-fix-label', text)
}
function unmark(el: HTMLElement) {
  for (const a of ['data-fix-on', 'data-fix-spot', 'data-fix-label', 'tabindex', 'aria-description']) el.removeAttribute(a)
}

type State = { open: string[]; checked: string[]; /** Job spots with exact records behind them (a crew line, an invoice). */ items?: Record<string, string[]> }
type Ask = { asked: string[]; /** null = a plain pointer (`?fix=spot`): nothing to re-check. */ url: string | null; label: (token: string) => string; job: boolean }

/** What the address asks for: a job's own spot (`?fix=<issue>`, on the job page) or a Needs you row's (`?fix=row`). */
function readAsk(search: string, jobId: string | undefined): Ask | null {
  const q = new URLSearchParams(search)
  const fix = q.get('fix')
  if (jobId) {
    if (!isFixKey(fix)) return null
    return { asked: [fix], url: `/api/needs-you/fix?job=${encodeURIComponent(jobId)}&fix=${fix}`, label: (k) => FIX_ISSUES[k as FixKey].label, job: true }
  }
  const row = q.get('row')
  const at = (q.get('at') ?? '').split(' ').filter(Boolean)
  // Point at things with a reason (a weather warning's jobs, lib/weather-work.ts): no rule to pass, so never "Fixed" by a re-check.
  if (fix === 'spot') return at.length ? { asked: at, url: null, label: () => (q.get('why') ?? '').slice(0, 40), job: false } : null
  if (fix !== 'row' || !row || at.length === 0) return null
  return { asked: at, url: `/api/needs-you/fix?row=${encodeURIComponent(row)}&at=${encodeURIComponent(at.join(' '))}`, label: () => rowSpotLabel(row), job: false }
}

/** The elements to ring for one token: the exact records when the server named them, else the whole spot. */
function targets(token: string, state: State, patient: boolean): HTMLElement[] {
  const all = spots(token)
  const items = state.items?.[token]
  if (!items?.length) return all
  const exact = all.flatMap((el) => items.flatMap((id) => Array.from(el.querySelectorAll<HTMLElement>(`[data-fix-item="${esc(id)}"]`))))
  // The records inside a card draw after it: wait for them before settling for the card.
  return exact.length ? exact : patient ? [] : all
}

/**
 * Mounted once in the app layout (Needs you rows, `?fix=row`) and on the job page with `jobId` (a job's own spots).
 */
export default function FixSpotlight({ jobId, open }: { jobId?: string; /** Opens the page section holding the element, if it has sections. */ open?: (el: HTMLElement) => void }) {
  const router = useRouter()
  const pathname = usePathname()
  const [search, setSearch] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const routerRef = useRef(router)
  routerRef.current = router
  const openRef = useRef(open)
  openRef.current = open

  useEffect(() => {
    setSearch(window.location.search)
    setNote(null)
  }, [jobId, pathname])

  useEffect(() => {
    if (!jobId) return
    const listen = (e: Event) => openRef.current?.((e as CustomEvent<HTMLElement>).detail)
    window.addEventListener(FIX_OPEN_EVENT, listen)
    return () => window.removeEventListener(FIX_OPEN_EVENT, listen)
  }, [jobId])

  useEffect(() => {
    const ask = readAsk(search, jobId)
    if (!ask) return
    let stopped = false
    let state: State | null = null
    let patient = true
    let arrived = false
    let moved = false
    let focused = false
    let stale = false
    // After this the page has had time to finish drawing: stop re-scrolling to the spot.
    let settled = false
    // The check failed: the page still goes to the spot, once.
    let gaveUp = false
    let landed = false
    // Nothing left to ring on arrival: go to the card that held it instead.
    let toHome = false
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
    window.addEventListener('keydown', userMoved)
    // A dragged scrollbar says none of the above: before we have landed, a page that moved while its height stayed is the person.
    const height = () => document.documentElement.scrollHeight
    let seenY = window.scrollY
    let seenHeight = height()
    const noteScroll = () => {
      if (!landed && height() === seenHeight && Math.abs(window.scrollY - seenY) > 2) moved = true
      seenY = window.scrollY
      seenHeight = height()
    }
    window.addEventListener('scroll', noteScroll, { passive: true })

    const paint = () => {
      if (!state) return
      const done = new Set<HTMLElement>()
      for (const token of state.open) {
        for (const el of targets(token, state, patient)) {
          if (done.has(el)) continue
          done.add(el)
          mark(el, 'open', ask.label(token), !ask.url)
          el.setAttribute('aria-description', ask.url ? `Needs work: ${ask.label(token)}` : ask.label(token))
        }
      }
      // A ring whose rule now passes says so and goes.
      document.querySelectorAll<HTMLElement>('[data-fix-on="open"]').forEach((el) => {
        if (done.has(el)) return
        if (!ask.url) return unmark(el)
        mark(el, 'fixed', 'Fixed')
        later(() => unmark(el), FIXED_FADE_MS)
      })
    }
    const go = () => {
      if (moved) return
      const first = ask.asked.find((t) => state?.open.includes(t)) ?? ask.asked[0]
      // Before the server answers, and while the exact record is still drawing, go to the card that holds it.
      const exact = state ? targets(first, state, patient) : []
      const all = toHome ? homes(first) : exact.length ? exact : spots(first)
      if (!all[0]) return
      for (let p = all[0].parentElement; p; p = p.parentElement) if (p instanceof HTMLDetailsElement) p.open = true
      window.dispatchEvent(new CustomEvent(FIX_OPEN_EVENT, { detail: all[0] }))
      later(() => {
        const el = all.find(onScreen)
        noteScroll()
        if (!el || moved) return
        el.scrollIntoView({ block: 'start' })
        landed = true
        seenY = window.scrollY
        if (gaveUp) settled = true
        // Drawn after the patient time (a slow card): settle shortly after landing on it.
        else if (!patient && !settled) later(() => { settled = true }, 1500)
        // Focus belongs to a ringed spot only.
        // A pointer at a schedule card does not take focus (a second outline on one card only); a form field does.
        if (!focused && el.hasAttribute('data-fix-on') && (ask.url || el.matches('input, textarea, select'))) {
          focused = true
          el.setAttribute('tabindex', '-1')
          el.focus({ preventScroll: true })
        }
      }, 80)
    }

    const giveUp = () => {
      gaveUp = true
      if (landed) settled = true
    }

    const check = async () => {
      let next: State
      if (!ask.url) next = { open: ask.asked, checked: ask.asked }
      else try {
        const res = await window.fetch(ask.url, { cache: 'no-store' })
        if (!res.ok) {
          giveUp()
          // Not theirs (4xx) says nothing and is never "fixed".
          return void (res.status >= 500 && !stopped && setNote('Couldn’t check'))
        }
        next = (await res.json()) as State
      } catch {
        giveUp()
        if (!stopped) setNote('Couldn’t check')
        return
      }
      if (stopped || !Array.isArray(next?.open)) return
      const before: string[] = state?.open ?? []
      state = next
      if (!arrived) {
        arrived = true
        const asked = ask.asked.filter((t) => next.open.includes(t))
        if (asked.length === 0) {
          if (ask.job ? fixOutcome(ask.asked[0], next as JobFixState) === 'done' : ask.asked.some((t) => spots(t).length > 0)) setNote('Already done')
          // A card still loading is waited for, like any spot.
          toHome = !!ask.url && ask.job
          patient = false
          settled = !toHome
          paint()
          if (toHome) go()
          return
        }
        paint()
        // A pointer's reason is already on the card: never a floating copy over it.
        setNote(!ask.url || targets(asked[0], next, true).length ? null : ask.label(asked[0]))
        // Cards above the spot load after the page: settle on it a few times.
        go()
        for (const ms of [600, 1500]) later(() => { paint(); go() }, ms)
        later(() => { patient = false; setNote(null); paint(); go(); settled = landed }, 3000)
        return
      }
      paint()
      if (before.some((t) => !next.open.includes(t))) {
        setNote('Fixed')
        // After "Fixed" has been read (a refresh can redraw what is under it), or on leaving if that is sooner.
        stale = true
        later(() => { setNote(null); refresh() }, FIXED_FADE_MS)
      }
    }

    // Rows that draw late (a list still loading, another tab) get their ring when they appear.
    let painting = 0
    const watcher = new MutationObserver(() => {
      if (painting) return
      painting = window.setTimeout(() => {
        painting = 0
        if (stopped) return
        noteScroll()
        paint()
        if (!settled) go()
      }, 120)
    })
    watcher.observe(document.body, { childList: true, subtree: true })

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
    if (ask.url) window.fetch = watching
    go()
    void check()

    return () => {
      stopped = true
      watcher.disconnect()
      if (window.fetch === watching) window.fetch = realFetch
      window.clearTimeout(pending)
      window.clearTimeout(painting)
      timers.forEach((t) => window.clearTimeout(t))
      window.removeEventListener('wheel', userMoved)
      window.removeEventListener('touchmove', userMoved)
      window.removeEventListener('pointerdown', userMoved)
      window.removeEventListener('keydown', userMoved)
      window.removeEventListener('scroll', noteScroll)
      document.querySelectorAll<HTMLElement>('[data-fix-on]').forEach(unmark)
      refresh()
    }
  }, [search, jobId])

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
