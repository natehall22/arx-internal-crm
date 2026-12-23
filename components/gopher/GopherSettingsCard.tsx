'use client'

import { useEffect, useState } from 'react'

import { Card, Checkbox } from '@/components/ui'

/** Owners, only with the paid add-on (the route answers 404 without it and nothing shows): busy-area suggestions on or off, saved at once. */
export default function GopherSettingsCard() {
  const [on, setOn] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    void fetch('/api/admin/gopher', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { areas: boolean } | null) => (d ? setOn(d.areas) : undefined))
      .catch(() => undefined)
  }, [])
  if (on === null) return null

  async function save(areas: boolean) {
    setOn(areas)
    setBusy(true)
    setFailed(false)
    const res = await fetch('/api/admin/gopher', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ areas }) }).catch(() => null)
    setBusy(false)
    if (res?.ok) return
    setOn(!areas)
    setFailed(true)
  }

  return (
    <Card className="mt-4 p-4">
      <label className="flex min-h-tap cursor-pointer items-center justify-between gap-4">
        <span>
          <span className="block text-ui-lg font-semibold text-ink">Busy area suggestions</span>
          <span className="block text-ui-base text-ink">Tells owners and sales managers when work picks up in one area. At most one a week each.</span>
        </span>
        <Checkbox role="switch" aria-label="Busy area suggestions" checked={on} disabled={busy} onChange={(e) => void save(e.target.checked)} />
      </label>
      {failed ? <p role="alert" className="mt-2 text-ui-base text-danger">Could not save. Try again.</p> : null}
    </Card>
  )
}
