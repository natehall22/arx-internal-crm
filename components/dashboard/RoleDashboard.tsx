'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'

import { tickerTile } from '@/components/dashboard/CardDashboard'
import CardGrid, { type ScoreboardContext } from '@/components/dashboard/CardGrid'
import OpsDashboard from '@/components/dashboard/OpsDashboard'
import { RoleFrameBottom, RoleFrameTop, type RoleFrameData } from '@/components/dashboard/RoleFrame'
import { HomeHeader, type HomeTop } from '@/components/home/HomeHeader'
import { HomeShortcuts } from '@/components/home/HomeShortcuts'
import { withStarts } from '@/lib/home-actions'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { StatTiles } from '@/components/ui/stat-tiles'
import { splitTickers, type CardData } from '@/lib/dashboard-cards'
import { DASHBOARD_ROLE_LABELS, type DashboardRole } from '@/lib/dashboard-roles'
import type { UiTone } from '@/lib/company-look'

export type RoleDashboardProps = {
  firstName: string
  role: DashboardRole
  cards: CardData[]
  layout: string[]
  offered: Array<{ key: string; label: string; description: string }>
  custom: boolean
  userId: string
  scoreboard: Omit<ScoreboardContext, 'userId'>
  /** The classic dashboard (`embedded`) with the classic sections this person keeps, drawn where the first of them sits. */
  classicNode?: ReactNode
  /** What the operations dashboard card needs (the same props /dashboard gave it before). */
  ops?: { profile: Parameters<typeof OpsDashboard>[0]['profile']; canJobBoard: boolean }
  /** What the classic dashboard drew outside its sections (outcome prompts, referrals, partners, commission, badges): for everyone. */
  frame?: RoleFrameData
  /** The company's look (lib/company-look.ts): the company's colors when the owner picked a look other than Plain. */
  tone?: UiTone
  /** Greeting, Quick create and shortcuts (the live page always sends it). */
  home?: HomeTop
}

type Segment = { kind: 'grid'; cards: CardData[] } | { kind: 'classic' } | { kind: 'widget'; key: string }

/** The cards below the number strip, in order: runs of grid cards, the classic block (once), and whole screens. Pure. */
export function segmentCards(cards: readonly CardData[]): Segment[] {
  const out: Segment[] = []
  let classicDone = false
  for (const c of cards) {
    if (c.kind === 'classic') { if (!classicDone) { out.push({ kind: 'classic' }); classicDone = true } continue }
    if (c.kind === 'widget') { out.push({ kind: 'widget', key: c.key }); continue }
    const last = out[out.length - 1]
    if (last && last.kind === 'grid') last.cards.push(c)
    else out.push({ kind: 'grid', cards: [c] })
  }
  return out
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
export default function RoleDashboard({ firstName, role, cards, layout, offered, custom, userId, scoreboard, classicNode, ops, frame, tone = 'plain', home }: RoleDashboardProps) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<string[]>(layout)
  const [dragging, setDragging] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<'saved' | 'reset' | null>(null)
  const busy = useRef(false)
  const label = new Map(offered.map((o) => [o.key, o.label]))
  const { tickers, rest } = splitTickers(cards)
  const dirty = draft.length !== layout.length || draft.some((k, i) => k !== layout[i])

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
      setSaved(method === 'PUT' ? 'saved' : 'reset')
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
      {home ? (
        <HomeHeader home={home} className="mb-4" actions={!editing ? <Button variant="secondary" onClick={() => { setDraft(layout); setError(null); setSaved(null); setEditing(true) }}>Customize</Button> : undefined} />
      ) : (
      <PageHeader
        title={`Welcome back, ${firstName || 'there'}!`}
        subtitle={SUBTITLE[role]}
        className="mb-2"
        actions={!editing ? <Button variant="secondary" onClick={() => { setDraft(layout); setError(null); setSaved(null); setEditing(true) }}>Customize</Button> : undefined}
      />
      )}
      {saved && !editing ? <p role="status" className="mb-3 text-sm font-semibold text-green-900">{saved === 'reset' ? 'Reset to standard.' : 'Saved. Your dashboard is updated.'}</p> : null}

      {frame ? <RoleFrameTop frame={frame} orgProfile={scoreboard.orgProfile} /> : null}

      {editing ? (
        <Card className="p-4 mb-6" aria-label="Customize your dashboard" data-customize role="region">
          <div className="sticky top-[env(safe-area-inset-top)] z-10 -mx-4 -mt-4 mb-3 flex flex-wrap items-center gap-2 rounded-t-ui border-b border-gray-200 bg-white px-4 py-3" data-customize-actions>
            <Button loading={saving} disabled={!dirty && !custom} onClick={() => send('PUT')}>{saving ? 'Saving…' : 'Save layout'}</Button>
            <Button variant="secondary" disabled={saving} onClick={() => { setEditing(false); setError(null) }}>Cancel</Button>
            {dirty ? <span role="status" className="text-sm font-semibold text-amber-900">Unsaved changes</span> : null}
            {error ? <p role="alert" className="basis-full rounded-ui bg-red-50 border border-red-200 px-3 py-2 text-sm font-medium text-red-900">{error}</p> : null}
          </div>
          <h2 className="text-lg font-semibold text-gray-900">Your cards</h2>
          <p className="text-sm text-gray-800 mt-1">Drag the handle or use Up and Down to arrange. Only your own dashboard changes. Standard for: {DASHBOARD_ROLE_LABELS[role]}.</p>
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
          {custom ? (
            <div className="mt-4 border-t border-gray-200 pt-3">
              <Button variant="secondary" disabled={saving} onClick={() => send('DELETE')}>Reset to standard now</Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      {cards.length === 0 ? (
        <Card className="p-6 text-gray-800">Every card is hidden. Tap Customize to add some back.</Card>
      ) : (
        <>
          {tickers.length > 0 ? <section aria-label="Your numbers" className="mb-4 sm:mb-6"><StatTiles tiles={withStarts(tickers.map((t) => tickerTile(t)), home?.quickCreate)} /></section> : null}
          {home ? <HomeShortcuts items={home.shortcuts} className="mb-4 sm:mb-6" /> : null}
          {segmentCards(rest).map((seg, i) =>
            seg.kind === 'grid' ? <div key={`g${i}`} className="mb-4 sm:mb-6"><CardGrid cards={seg.cards} scoreboard={{ ...scoreboard, userId }} tone={tone} /></div>
            : seg.kind === 'classic' ? <div key="classic" data-card="classic">{classicNode ?? null}</div>
            : ops ? <div key={seg.key} className="mb-4 sm:mb-6" data-card={seg.key}><OpsDashboard profile={ops.profile} canJobBoard={ops.canJobBoard} /></div> : null
          )}
        </>
      )}
      {frame ? <RoleFrameBottom frame={frame} /> : null}
    </div>
  )
}
