'use client'

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

/** Move one key to a new place in a list (pure helper for drag and the up / down buttons). */
export function moveKey(list: readonly string[], key: string, to: number): string[] {
  const from = list.indexOf(key)
  if (from < 0) return [...list]
  const next = list.filter((k) => k !== key)
  next.splice(Math.max(0, Math.min(next.length, to)), 0, key)
  return next
}

export type CustomizeOffer = { key: string; label: string; description: string; /** Who sees it ("Office"), when the list is shared by roles. */ tag?: string }

/**
 * Customize dashboard, on the page (one editor for both dashboards — moved out of RoleDashboard, 2026-12-23): drag the handle or use
 * Up / Down to arrange, Hide, Add from the ready-made cards, Save, Cancel, Reset to standard. It edits a list of card keys only;
 * where the list is stored is the caller's (`save` / `reset`), so there is never a second store: a person's own layout
 * (/api/dashboard/layout) or the company's card list (/api/admin/dashboard-cards, the same data as Settings → Dashboard settings).
 * `save` / `reset` answer an error sentence, or null when saved.
 */
export default function CustomizePanel({ layout, offered, labelOf, tagOf, intro, canReset, save, reset, onDone, onCancel }: {
  layout: string[]
  offered: CustomizeOffer[]
  labelOf: (key: string) => string
  tagOf?: (key: string) => string | undefined
  intro: string
  canReset: boolean
  save: (keys: string[]) => Promise<string | null>
  reset?: () => Promise<string | null>
  onDone: (kind: 'saved' | 'reset') => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState<string[]>(layout)
  const [dragging, setDragging] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)
  const dirty = draft.length !== layout.length || draft.some((k, i) => k !== layout[i])

  async function run(kind: 'saved' | 'reset') {
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError(null)
    try {
      const err = kind === 'saved' ? await save(draft) : await (reset ?? (async () => null))()
      if (err) { setError(err); return }
      onDone(kind)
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
  const name = (k: string) => labelOf(k)
  const left = offered.filter((o) => !draft.includes(o.key))

  return (
    <Card className="p-4 mb-6" aria-label="Customize your dashboard" data-customize role="region">
      <div className="sticky top-[env(safe-area-inset-top)] z-10 -mx-4 -mt-4 mb-3 flex flex-wrap items-center gap-2 rounded-t-ui border-b border-gray-200 bg-white px-4 py-3" data-customize-actions>
        <Button loading={saving} disabled={!dirty && !canReset} onClick={() => run('saved')}>{saving ? 'Saving…' : 'Save layout'}</Button>
        <Button variant="secondary" disabled={saving} onClick={() => { setError(null); onCancel() }}>Cancel</Button>
        {dirty ? <span role="status" className="text-sm font-semibold text-amber-900">Unsaved changes</span> : null}
        {error ? <p role="alert" className="basis-full rounded-ui bg-red-50 border border-red-200 px-3 py-2 text-sm font-medium text-red-900">{error}</p> : null}
      </div>
      <h2 className="text-lg font-semibold text-gray-900">Your cards</h2>
      <p className="text-sm text-gray-800 mt-1">{intro}</p>
      {draft.length === 0 ? <p className="mt-3 text-sm text-gray-800">Every card is hidden. Add some below, or reset to standard.</p> : null}
      <ol className="mt-3 divide-y divide-gray-100 border-y border-gray-100" onPointerMove={onMove} onPointerUp={() => setDragging(null)} onPointerCancel={() => setDragging(null)}>
        {draft.map((k, i) => (
          <li key={k} data-layout-key={k} className={`flex items-center gap-1 sm:gap-2 py-1 ${dragging === k ? 'bg-amber-50' : ''}`}>
            <Button variant="ghost" size="icon" aria-label={`Drag ${name(k)}`} className="cursor-grab touch-none select-none"
              onPointerDown={(e) => { e.preventDefault(); (e.currentTarget.closest('ol') as HTMLElement | null)?.setPointerCapture?.(e.pointerId); setDragging(k) }}>
              <span aria-hidden="true" className="text-xl leading-none">⠿</span>
            </Button>
            <span className="flex-1 min-w-0 text-base font-medium text-gray-900 truncate">
              {name(k)}
              {tagOf?.(k) ? <span className="ml-2 text-sm font-normal text-gray-800">{tagOf(k)}</span> : null}
            </span>
            <Button variant="secondary" size="sm" disabled={i === 0} onClick={() => setDraft((d) => moveKey(d, k, i - 1))} aria-label={`Move ${name(k)} up`}>Up</Button>
            <Button variant="secondary" size="sm" disabled={i === draft.length - 1} onClick={() => setDraft((d) => moveKey(d, k, i + 1))} aria-label={`Move ${name(k)} down`}>Down</Button>
            <Button variant="secondary" size="sm" onClick={() => setDraft((d) => d.filter((x) => x !== k))} aria-label={`Hide ${name(k)}`}>Hide</Button>
          </li>
        ))}
      </ol>
      <h3 className="mt-5 text-base font-semibold text-gray-900">Add a card</h3>
      {left.length === 0 ? (
        <p className="mt-1 text-sm text-gray-800">Every card you can use is on your dashboard.</p>
      ) : (
        <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {left.map((o) => (
            <li key={o.key} className="flex items-start gap-3 rounded-ui border border-gray-200 p-3" data-add-card={o.key}>
              <div className="flex-1 min-w-0">
                <p className="text-base font-medium text-gray-900">{o.label}{o.tag ? <span className="ml-2 text-sm font-normal text-gray-800">{o.tag}</span> : null}</p>
                {o.description ? <p className="text-sm text-gray-800">{o.description}</p> : null}
              </div>
              <Button size="sm" className="shrink-0" onClick={() => setDraft((d) => [...d, o.key])} aria-label={`Add ${o.label}`}>Add</Button>
            </li>
          ))}
        </ul>
      )}
      {canReset && reset ? (
        <div className="mt-4 border-t border-gray-200 pt-3">
          <Button variant="secondary" disabled={saving} onClick={() => run('reset')}>Reset to standard now</Button>
        </div>
      ) : null}
    </Card>
  )
}
