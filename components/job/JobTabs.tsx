'use client'

/**
 * The job page's ONE tab bar and its panels. The bar sticks while the page scrolls; a phone shows all six in two short rows
 * (nothing behind a menu or off the side). A panel's cards mount when it is first opened and stay. Which tab is showing
 * lives in the address (?tab=), so Back, refresh and a shared link land on it (lib/job-tabs.ts has the map).
 */
import { ChevronRight } from 'lucide-react'
import { useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { holdInView } from '@/lib/client/hold-in-view'
import { JOB_TAB_LABELS, isJobTab, jobTabForAnchor, jobTabFromAddress, type JobTab } from '@/lib/job-tabs'

const tabBarId = 'job-tabs'
const panelId = (tab: JobTab) => `job-panel-${tab}`

/** Open every folded row around an element, so a link or a "Fix it" spot is on screen. */
export function openRowsAround(el: Element | null) {
  for (let d = el?.closest('details') ?? null; d; d = d.parentElement?.closest('details') ?? null) d.open = true
}

export function useJobTabs(initialTab: JobTab | null) {
  const [tab, setTab] = useState<JobTab>(initialTab ?? 'overview')
  const [seen, setSeen] = useState<ReadonlyArray<JobTab>>([initialTab ?? 'overview'])
  const stopHold = useRef<() => void>(() => {})

  const show = useCallback((next: JobTab) => {
    setTab(next)
    setSeen((prev) => (prev.includes(next) ? prev : [...prev, next]))
  }, [])

  /** Bring a spot into view, opening its row. It may not exist yet (its card mounts with the tab). */
  const goTo = useCallback((anchor: string) => {
    stopHold.current()
    stopHold.current = holdInView(() => {
      const el = document.getElementById(anchor)
      openRowsAround(el)
      return el
    })
  }, [])

  /** A tap: show the tab, put it in the address, and optionally go to a spot on it. */
  const select = useCallback((next: JobTab, anchor?: string) => {
    stopHold.current()
    show(next)
    const url = new URL(window.location.href)
    const already = url.searchParams.get('tab') === next && !url.hash
    url.searchParams.set('tab', next)
    url.searchParams.delete('fix')
    url.hash = ''
    if (!already) window.history.pushState(null, '', `${url.pathname}${url.search}`)
    if (anchor) return goTo(anchor)
    // Another tab starts at its top with the bar above it, so what it holds is on screen without scrolling (the longer
    // way down to a part has a jump button, JumpRow). Back on Overview the page only moves if the bar was passed.
    const bar = document.getElementById(tabBarId)
    if (next !== 'overview' || (bar && bar.getBoundingClientRect().top <= 0)) goTo(panelId(next))
  }, [show, goTo])

  useEffect(() => {
    const fromAddress = () => {
      const { search, hash } = window.location
      const anchor = hash.replace(/^#/, '')
      // An anchor that is not listed: the tab of the block holding it, when that block is already on the page.
      const holder = anchor ? document.getElementById(anchor)?.closest('[data-job-tab]')?.getAttribute('data-job-tab') : null
      const next = jobTabFromAddress(search, hash) ?? jobTabForAnchor(hash, holder)
      return { next, anchor }
    }
    const apply = (fallback: JobTab | null) => {
      const { next, anchor } = fromAddress()
      const to = next ?? fallback
      if (to) show(to)
      // FixSpotlight does its own scrolling for ?fix=.
      if (anchor && !new URLSearchParams(window.location.search).has('fix')) goTo(anchor)
    }
    apply(null)
    const onPop = () => apply(initialTab ?? 'overview')
    const onHash = () => apply(null)
    window.addEventListener('popstate', onPop)
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('hashchange', onHash)
      stopHold.current()
    }
  }, [show, goTo, initialTab])

  // A Next link to this same page (the file header's next step) changes the address without remounting or firing popstate:
  // follow its ?tab=. Only a change counts, so the arrival rules above (?fix=, #anchor) are not overridden.
  const asked = useSearchParams()?.get('tab') ?? null
  const askedBefore = useRef(asked)
  useEffect(() => {
    if (asked === askedBefore.current) return
    askedBefore.current = asked
    if (isJobTab(asked)) show(asked)
    // The address lost its ?tab= (the header's "Owed" link to this same page): back to what the page was opened on.
    else if (asked === null) show(jobTabFromAddress(window.location.search, window.location.hash) ?? initialTab ?? 'overview')
  }, [asked, show, initialTab])

  return { tab, seen, select, show }
}

export function JobTabBar({ tabs, active, attention, labels, onSelect }: { tabs: ReadonlyArray<JobTab>; active: JobTab; attention: ReadonlyArray<JobTab>; labels?: Partial<Record<JobTab, string>>; onSelect: (t: JobTab) => void }) {
  // The arrow keys move along the tabs (one tab stop for the whole bar), as a tab list promises.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.indexOf(active)
    const to = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null
    if (to === null) return
    e.preventDefault()
    const next = tabs[(to + tabs.length) % tabs.length]
    onSelect(next)
    document.getElementById(`job-tab-${next}`)?.focus({ preventScroll: true })
  }
  return (
    <div id={tabBarId} data-testid="job-tabs" className="sticky top-0 z-30 -mx-1 bg-surface-subtle px-1 py-2 max-lg:py-1 print:hidden">
      <div role="tablist" aria-label="Job sections" onKeyDown={onKeyDown} className="look-card grid grid-cols-3 gap-1 rounded-box border border-surface-line bg-surface p-1 shadow-card max-lg:gap-0.5 max-lg:p-0 lg:flex">
        {tabs.map((t) => {
          const on = t === active
          return (
            <button
              key={t}
              type="button"
              role="tab"
              id={`job-tab-${t}`}
              aria-selected={on}
              tabIndex={on ? 0 : -1}
              aria-controls={panelId(t)}
              onClick={() => onSelect(t)}
              className={`relative inline-flex min-h-tap min-w-0 items-center justify-center rounded-ui px-1 text-ui-sm leading-tight text-ink sm:px-3 sm:text-ui-base lg:flex-auto lg:whitespace-nowrap ${on ? 'bg-accent-soft font-semibold ring-1 ring-inset ring-accent' : 'font-medium hover:bg-inset'}`}
            >
              <span className="min-w-0 text-center">{labels?.[t] ?? JOB_TAB_LABELS[t]}</span>
              {attention.includes(t) ? (
                <>
                  <span aria-hidden="true" data-testid={`job-tab-dot-${t}`} className="absolute right-1 top-1.5 h-2 w-2 rounded-full bg-amber-600" />
                  <span className="sr-only">needs you</span>
                </>
              ) : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** The parts of a long tab, one tap each. */
export function JumpRow({ parts, onGo }: { parts: ReadonlyArray<{ label: string; anchor: string }>; onGo: (anchor: string) => void }) {
  return (
    <nav aria-label="Parts of this tab" data-testid="job-jump" className="flex flex-wrap gap-2">
      {parts.map((p) => (
        <Button key={p.anchor} variant="secondary" size="sm" onClick={() => onGo(p.anchor)}>{p.label}</Button>
      ))}
    </nav>
  )
}

/** One tab's content. Nothing inside is rendered until the tab has been opened. */
export function JobPanel({ tab, active, mounted, plain = false, children }: { tab: JobTab; active: boolean; mounted: boolean; /** true = the children are their own cards; else they are rows of one card. */ plain?: boolean; children: React.ReactNode }) {
  return (
    <div role="tabpanel" id={panelId(tab)} aria-labelledby={`job-tab-${tab}`} className={active ? 'scroll-mt-32 lg:scroll-mt-20' : 'hidden'}>
      {mounted ? (
        plain ? <div className="flex flex-col gap-4">{children}</div> : <div className="job-rows look-card overflow-hidden rounded-card border border-surface-line bg-surface text-ink shadow-card">{children}</div>
      ) : null}
    </div>
  )
}

/**
 * A compact row that opens in place: a title, one short line about it, a chevron. The card inside stays mounted while the
 * row is closed; a card that shows nothing to this person takes its row with it (.job-row in globals.css).
 */
export function JobRow({ tab, title, summary, id, defaultOpen = false, children }: { tab: JobTab; title: string; summary?: React.ReactNode; id?: string; defaultOpen?: boolean; children: React.ReactNode }) {
  return (
    <div data-job-tab={tab} data-job-row id={id} className="job-row scroll-mt-32 lg:scroll-mt-20">
      <details open={defaultOpen || undefined} className="group/row">
        <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden">
          <span className="shrink-0 text-base font-semibold text-ink">{title}</span>
          <span className="min-w-0 flex-1 truncate text-right text-ui-base text-ink">{summary}</span>
          <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-ink transition-transform group-open/row:rotate-90" strokeWidth={1.75} />
        </summary>
        <div className="job-row-body pt-2">{children}</div>
      </details>
    </div>
  )
}
