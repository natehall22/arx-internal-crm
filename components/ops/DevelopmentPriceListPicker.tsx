'use client'

import { useRouter } from 'next/navigation'
import * as React from 'react'

import { Field, Select } from '@/components/ui'
import type { BoardData } from '@/lib/development-board'

type Lists = NonNullable<BoardData['priceLists']>

/**
 * Developments board → a development's detail: which price list this builder's lots here price from (owners and admins only; the
 * board sends `priceLists` only to them). "The builder's own list" clears it. Saves on change through the one writer
 * (`PUT /api/ops/developments/price-list` → setDevelopmentPriceList), then refreshes the board so it never shows a stale choice.
 */
export default function DevelopmentPriceListPicker({ lists, customerId, development, current }: { lists: Lists; customerId: string; development: string; current: string | null }) {
  const router = useRouter()
  const [value, setValue] = React.useState(current ?? '')
  // The server's answer is the truth: after a save refreshes the board, a new `current` replaces what is shown.
  React.useEffect(() => setValue(current ?? ''), [current])
  const [state, setState] = React.useState<{ kind: 'idle' | 'saving' | 'saved' } | { kind: 'error'; text: string }>({ kind: 'idle' })
  const busy = React.useRef(false)
  const own = lists.customerList[customerId] ?? null
  const ownName = own ? lists.options.find((o) => o.id === own)?.name ?? null : null
  // Retired lists are offered only when one is already set here (it keeps showing; nothing new goes on it).
  const options = lists.options.filter((o) => !o.retired || o.id === value || o.id === current)

  if (!lists.ready) {
    return (
      <p className="rounded-ui border border-surface-line bg-surface p-3 text-ui-base text-ink" data-testid="dev-price-list-not-ready">
        Price list per development needs a database update first. Lots here use the builder’s own price list.
      </p>
    )
  }

  async function save(next: string) {
    if (busy.current) return
    busy.current = true
    const before = value
    setValue(next)
    setState({ kind: 'saving' })
    try {
      const res = await fetch('/api/ops/developments/price-list', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId, development, pricebookId: next || null }),
      })
      const j = (await res.json().catch(() => ({}))) as { error?: string; pricebookId?: string | null }
      if (!res.ok) {
        setValue(before)
        setState({ kind: 'error', text: j.error || 'Could not save. Try again.' })
      } else {
        setValue(j.pricebookId ?? '')
        setState({ kind: 'saved' })
        // Re-read the board so every place on it (and a later visit) shows the saved list, never a stale one.
        router.refresh()
      }
    } catch {
      setValue(before)
      setState({ kind: 'error', text: 'Could not save. Check your connection and try again.' })
    } finally {
      busy.current = false
    }
  }

  return (
    <div className="flex max-w-md flex-col gap-1" data-testid="dev-price-list">
      <Field label="Price list for these lots">
        {(p) => (
          <Select {...p} className="bg-white text-base text-ink" value={value} disabled={state.kind === 'saving'} onChange={(e) => save(e.target.value)}>
            <option value="">{ownName ? `Builder’s own list (${ownName})` : 'Builder’s own list'}</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
                {o.retired ? ' (retired)' : ''}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <p className="text-ui-sm text-ink" role="status" aria-live="polite">
        {state.kind === 'saving' ? 'Saving…' : state.kind === 'saved' ? 'Saved. New lot work and quotes for these lots use this list.' : state.kind === 'error' ? <span className="font-semibold text-red-800">{state.text}</span> : 'Lot work and quotes for this builder’s lots here use this list.'}
      </p>
    </div>
  )
}
