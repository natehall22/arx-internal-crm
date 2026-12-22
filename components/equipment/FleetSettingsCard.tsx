'use client'

import { useEffect, useState } from 'react'

import { Button, Card } from '@/components/ui'
import { Field, Select } from '@/components/ui/field'

/** Settings → Jobs & plans → Fleet: who gets fleet Tasks (problems, service, registration, insurance). Owners only; hidden otherwise. */
export default function FleetSettingsCard() {
  const [data, setData] = useState<{ taskUserId: string | null; people: Array<{ id: string; name: string }> } | null>(null)
  const [pick, setPick] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void fetch('/api/equipment/settings', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return
        setData(d)
        setPick(d.taskUserId ?? '')
      })
  }, [])
  if (!data) return null
  return (
    <Card className="flex flex-col gap-3 p-4 text-ink">
      <h2 className="text-lg font-bold text-ink">Fleet & equipment</h2>
      <p className="text-base text-ink">Who gets a Task when a crew reports a problem, or service, registration or insurance comes due. A piece with its own service person goes to that person.</p> {/* roofing-ok: vehicle insurance expiry, not a claim */}
      <Field label="Fleet Tasks go to">
        {(p) => (
          <Select {...p} value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">The first owner (default)</option>
            {data.people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        )}
      </Field>
      {msg ? <p className="text-base font-semibold text-ink">{msg}</p> : null}
      <Button
        className="self-start"
        loading={busy}
        onClick={async () => {
          setBusy(true)
          setMsg(null)
          const res = await fetch('/api/equipment/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskUserId: pick || null }) }).catch(() => null)
          const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string }
          setBusy(false)
          setMsg(res && res.ok ? 'Saved' : out.error || 'Couldn’t save')
        }}
      >
        Save
      </Button>
    </Card>
  )
}
