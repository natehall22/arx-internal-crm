'use client'

import * as React from 'react'

import { Button, Card, Field, Select } from '@/components/ui'
import { REPORT_LINK_EXPIRY_CHOICES } from '@/lib/inspection-report/share-link-rules'

/** Owners: how long an inspection report's share link keeps opening (Settings → Quotes & signing). */
export default function ReportLinksCard() {
  const [months, setMonths] = React.useState<string | null>(null)
  const [msg, setMsg] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    void fetch('/api/admin/report-links', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { settings?: { expiryMonths: number | null } } | null) => d?.settings && setMonths(d.settings.expiryMonths == null ? 'never' : String(d.settings.expiryMonths)))
  }, [])
  if (months == null) return null

  async function save() {
    setBusy(true)
    setMsg(null)
    const res = await fetch('/api/admin/report-links', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiryMonths: months === 'never' ? null : Number(months) }) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string }
    setBusy(false)
    setMsg(res?.ok ? 'Saved' : out.error || 'Couldn’t save')
  }

  return (
    <Card className="flex flex-col gap-3 p-4 text-[#2c2c2a]">
      <h2 className="text-lg font-bold">Inspection report links</h2>
      <p className="text-base">How long the link in a report email keeps opening, counted from the last time it was sent. Sending it again starts the count over. To stop one link now, open the report and tap Turn off link.</p>
      <Field label="Links stop working after">
        {(a) => (
          <Select {...a} className="text-base" value={months} onChange={(e) => setMonths(e.target.value)}>
            <option value="never">Never</option>
            {REPORT_LINK_EXPIRY_CHOICES.map((m) => (
              <option key={m} value={String(m)}>{m} months</option>
            ))}
          </Select>
        )}
      </Field>
      <div className="flex items-center gap-3">
        <Button onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        {msg ? <span role="status" className="text-base">{msg}</span> : null}
      </div>
    </Card>
  )
}
