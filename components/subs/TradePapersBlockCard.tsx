'use client'

import * as React from 'react'

import { Checkbox } from '@/components/ui/checkbox'
import { toast } from '@/components/ui/toast'

/** Owners: out-of-date papers only warn (default), or stop the crew from being scheduled. */
export default function TradePapersBlockCard({ on, onChanged }: { on: boolean; onChanged: () => Promise<unknown> }) {
  const [saving, setSaving] = React.useState(false)
  const save = async (block: boolean) => {
    setSaving(true)
    const res = await fetch('/api/admin/subs/papers', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ block }) }).catch(() => null)
    const data = (await res?.json().catch(() => null)) as { error?: string } | null
    if (res?.ok) toast.success('Saved')
    else toast.error(data?.error || 'Could not save. Try again.')
    await onChanged()
    setSaving(false)
  }
  return (
    <label className="look-card mb-4 flex min-h-tap items-start gap-3 rounded-card border border-surface-line bg-surface p-4 text-ui-base text-ink shadow-card">
      <Checkbox checked={on} disabled={saving} onChange={(e) => void save(e.target.checked)} />
      <span>
        <span className="block font-semibold">Don’t schedule a crew with out-of-date papers</span>
        <span className="block text-ui-sm">
          {on ? 'On: a paper that ran out stops the booking. Jobs already on the schedule stay, but can’t move past the end date.' : 'Off: you get a warning and can still book.'} A paper with no date never stops it.
        </span>
      </span>
    </label>
  )
}
