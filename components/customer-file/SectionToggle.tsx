'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'

import { toggleSection, type SectionTab } from '@/lib/customer-file/sections'

/**
 * A section's header: title, a one-line summary and a chevron (a 44px button). Opening or closing re-renders the page with
 * `?open=` (so a closed section is never loaded — the server renders only the open ones) and remembers the choice per person
 * (users.ui_prefs.fileSections, best-effort).
 */
export default function SectionToggle({ base, tab, title, summary, open, openSet }: { base: string; tab: SectionTab; title: string; summary: string; open: boolean; openSet: SectionTab[] }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const next = toggleSection(openSet, tab)
  function go() {
    void fetch('/api/file-prefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileSections: next }) }).catch(() => {})
    start(() => router.replace(`${base}?open=${next.join(',')}`, { scroll: false }))
  }
  return (
    <h2 className="m-0">
      <button
        type="button"
        onClick={go}
        aria-expanded={open}
        aria-controls={`sec-body-${tab}`}
        className="flex min-h-tap w-full items-center gap-3 rounded-ui border border-surface-line bg-surface px-4 py-2 text-left"
      >
        <span className="text-ui-base font-semibold text-ink">{title}</span>
        <span className="min-w-0 flex-1 truncate text-ui-sm text-ink-muted">{open ? '' : summary}</span>
        <span aria-hidden="true" className={`text-ink transition-transform ${open ? 'rotate-90' : ''} ${pending ? 'opacity-50' : ''}`}>▸</span>
      </button>
    </h2>
  )
}
