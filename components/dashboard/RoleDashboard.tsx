'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

import { tickerTile } from '@/components/dashboard/CardDashboard'
import CardGrid, { type ScoreboardContext } from '@/components/dashboard/CardGrid'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { StatTiles } from '@/components/ui/stat-tiles'
import { splitTickers, type CardData } from '@/lib/dashboard-cards'
import { DASHBOARD_ROLE_LABELS, type DashboardRole } from '@/lib/dashboard-roles'

export type RoleDashboardProps = {
  firstName: string
  role: DashboardRole
  cards: CardData[]
  layout: string[]
  offered: Array<{ key: string; label: string; description: string }>
  custom: boolean
  userId: string
  scoreboard: Omit<ScoreboardContext, 'userId'>
}

const SUBTITLE: Record<DashboardRole, string> = {
  owner: 'How the company is doing this month.',
  ops: 'Today’s work and what needs you. No money shown.',
  sales: 'Your own numbers this month.',
}

/** Move one key to a new place in a list (pure helper for drag and the up / down buttons). */
export function moveKey(list: readonly string[], key: string, to: number): string[] {
  const from = list.indexOf(key)
  if (from < 0) return [...list]
  const next = list.filter((k) => k !== key)
  next.splice(Math.max(0, Math.min(next.length, to)), 0, key)
  return next
}

/**
 * The role dashboard (lib/dashboard-roles.ts): the person's own cards in their order, drawn by the SAME card grid as the card
 * dashboard, with a Customize mode — drag (or Up / Down) to reorder, Hide, Add from the ready-made cards, Reset to standard.
 * Saving goes to /api/dashboard/layout, which accepts only cards this person may see; the page then reloads its numbers.
 */
export default function RoleDashboard({ firstName, role, cards, layout, offered, custom, userId, scoreboard }: RoleDashboardProps) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<string[]>(layout)
  const [dragging, setDragging] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)
  const memoryPrefix = `${userId}:dash`
  const label = new Map(offered.map((o) => [o.key, o.label]))
  const { tickers, rest } = splitTickers(cards)

  async function send(method: 'PUT' | 'DELETE') {
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError(null)
    try {
      const r = await fetch('/api/dashboard/layout', { method, headers: { 'Content-Type': 'application/json' }, ...(method === 'PUT' ? { body: JSON.stringify({ cards: draft }) } : {}) })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setError(typeof d.error === 'string' ? d.error : 'Could not save. Try again.'); return }
      setEditing(false)
      router.refresh()
    } catch {
      setError('Could not save. Check your connection and try again.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const onMove = (e: ReactPointerEvent<HTMLOListElement>) => {
    if (!dragging) return
    const over = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-layout-key]')
    const key = over?.dataset.layoutKey
    if (key && key !== dragging) setDraft((d) => moveKey(d, dragging, d.indexOf(key)))
  }

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8" data-role-dashboard={role}>
      <PageHeader
        title={`Welcome back, ${firstName || 'there'}!`}
        subtitle={SUBTITLE[role]}
        className="mb-2"
        actions={!editing ? <Button variant="secondary" onClick={() => { setDraft(layout); setError(null); setEditing(true) }}>Customize</Button> : undefined}
      />

      {editing ? (
        <Card className="p-4 mb-6" aria-label="Customize your dashboard" data-customize role="region">
          <h2 className="text-lg font-semibold text-gray-900">Your cards</h2>
          <p className="text-sm text-gray-800 mt-1">Drag the handle or use Up and Down to arrange. Only your own dashboard changes. Standard for: {DASHBOARD_ROLE_LABELS[role]}.</p>
          {error ? <p role="alert" className="mt-3 rounded-ui bg-red-50 border border-red-200 px-3 py-2 text-sm font-medium text-red-900">{error}</p> : null}
          {draft.length === 0 ? <p className="mt-3 text-sm text-gray-800">Every card is hidden. Add some below, or reset to standard.</p> : null}
          <ol className="mt-3 divide-y divide-gray-100 border-y border-gray-100" onPointerMove={onMove} onPointerUp={() => setDragging(null)} onPointerCancel={() => setDragging(null)}>
            {draft.map((k, i) => (
              <li key={k} data-layout-key={k} className={`flex items-center gap-1 sm:gap-2 py-1 ${dragging === k ? 'bg-amber-50' : ''}`}>
                <Button variant="ghost" size="icon" aria-label={`Drag ${label.get(k) ?? k}`} className="cursor-grab touch-none select-none"
                  onPointerDown={(e) => { e.preventDefault(); (e.currentTarget.closest('ol') as HTMLElement | null)?.setPointerCapture?.(e.pointerId); setDragging(k) }}>
                  <span aria-hidden="true" className="text-xl leading-none">⠿</span>
                </Button>
                <span className="flex-1 min-w-0 text-base font-medium text-gray-900 truncate">{label.get(k) ?? k}</span>
                <Button variant="secondary" size="sm" disabled={i === 0} onClick={() => setDraft((d) => moveKey(d, k, i - 1))} aria-label={`Move ${label.get(k) ?? k} up`}>Up</Button>
                <Button variant="secondary" size="sm" disabled={i === draft.length - 1} onClick={() => setDraft((d) => moveKey(d, k, i + 1))} aria-label={`Move ${label.get(k) ?? k} down`}>Down</Button>
                <Button variant="secondary" size="sm" onClick={() => setDraft((d) => d.filter((x) => x !== k))} aria-label={`Hide ${label.get(k) ?? k}`}>Hide</Button>
              </li>
            ))}
          </ol>
          <h3 className="mt-5 text-base font-semibold text-gray-900">Add a card</h3>
          {offered.filter((o) => !draft.includes(o.key)).length === 0 ? (
            <p className="mt-1 text-sm text-gray-800">Every card you can use is on your dashboard.</p>
          ) : (
            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
              {offered.filter((o) => !draft.includes(o.key)).map((o) => (
                <li key={o.key} className="flex items-start gap-3 rounded-ui border border-gray-200 p-3" data-add-card={o.key}>
                  <div className="flex-1 min-w-0">
                    <p className="text-base font-medium text-gray-900">{o.label}</p>
                    {o.description ? <p className="text-sm text-gray-800">{o.description}</p> : null}
                  </div>
                  <Button size="sm" className="shrink-0" onClick={() => setDraft((d) => [...d, o.key])} aria-label={`Add ${o.label}`}>Add</Button>
                </li>
              ))}
            </ul>
          )}
          <div className="sticky bottom-0 -mx-4 mt-4 flex flex-wrap gap-2 border-t border-gray-200 bg-white px-4 py-3 sm:static sm:mx-0 sm:px-0">
            <Button loading={saving} onClick={() => send('PUT')}>{saving ? 'Saving…' : 'Save'}</Button>
            <Button variant="secondary" disabled={saving} onClick={() => { setEditing(false); setError(null) }}>Cancel</Button>
            {custom ? <Button variant="secondary" disabled={saving} className="sm:ml-auto" onClick={() => send('DELETE')}>Reset to standard</Button> : null}
          </div>
        </Card>
      ) : null}

      {cards.length === 0 ? (
        <Card className="p-6 text-gray-800">Every card is hidden. Tap Customize to add some back.</Card>
      ) : (
        <>
          {tickers.length > 0 ? <section aria-label="Your numbers" className="mb-4 sm:mb-6"><StatTiles tiles={tickers.map((t) => tickerTile(t, memoryPrefix))} /></section> : null}
          {rest.length > 0 ? <CardGrid cards={rest} memoryPrefix={memoryPrefix} scoreboard={{ ...scoreboard, userId }} /> : null}
        </>
      )}
    </div>
  )
}
