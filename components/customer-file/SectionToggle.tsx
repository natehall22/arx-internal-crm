'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronRight } from 'lucide-react'

import { setActiveSection } from '@/lib/customer-file/active-section'
import { logFileEvent } from '@/lib/customer-file/events'
import { toggleSection, type SectionTab } from '@/lib/customer-file/sections'

// The open set lives HERE, in the browser, while taps are in flight: every header on the page shares it, so two quick taps (the
// same or different sections) each build on the last tap, never on the server's older answer. The server's set only replaces it
// once nothing is waiting.
const store = new Map<string, SectionTab[]>()
let inflight = 0

/**
 * A section's header: title, a one-line summary and a chevron (a 44px button). Opening or closing re-renders the page with
 * `?open=` (so a closed section is never loaded — the server renders only the open ones) and remembers the choice per person
 * (users.ui_prefs.fileSections, best-effort).
 */
export default function SectionToggle({ base, tab, title, summary, open, openSet }: { base: string; tab: SectionTab; title: string; summary: string; open: boolean; openSet: SectionTab[] }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [shown, setShown] = useState(open)
  const mine = useRef(0)
  const key = base

  // Server answer arrived: adopt it when no tap of this page is still waiting.
  useEffect(() => {
    if (inflight === 0) store.set(key, openSet)
    setShown(open)
  }, [key, open, openSet])
  // A transition finished: release the taps this header made.
  useEffect(() => {
    if (!pending && mine.current > 0) {
      inflight = Math.max(0, inflight - mine.current)
      mine.current = 0
    }
  }, [pending])

  function go() {
    const next = toggleSection(store.get(key) ?? openSet, tab)
    store.set(key, next)
    inflight += 1
    mine.current += 1
    setShown(next.includes(tab))
    if (next.includes(tab)) setActiveSection(tab)
    logFileEvent(next.includes(tab) ? 'section_open' : 'section_close', tab)
    void fetch('/api/file-prefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileSections: next }) }).catch(() => {})
    start(() => router.replace(`${base}?open=${next.join(',')}`, { scroll: false }))
  }
  return (
    <h2 className="m-0">
      <button
        type="button"
        onClick={go}
        aria-expanded={shown}
        aria-controls={`sec-body-${tab}`}
        className="look-card flex min-h-12 w-full items-center gap-3 rounded-card border border-surface-line bg-surface px-4 py-2 text-left shadow-card"
      >
        <span className="look-card-title text-ui-section font-semibold text-ink">{title}</span>
        <span className="min-w-0 flex-1 truncate text-ui-sm text-ink-muted">{shown ? '' : summary}</span>
        <ChevronRight aria-hidden="true" className={`h-5 w-5 shrink-0 text-ink transition-transform ${shown ? 'rotate-90' : ''} ${pending ? 'opacity-50' : ''}`} strokeWidth={1.75} />
      </button>
    </h2>
  )
}
