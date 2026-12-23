'use client'

import { useEffect, useState } from 'react'

import { Button, Card, Field, Input } from '@/components/ui'
import { GOPHER_SETTING_DEFS, GOPHER_SETTING_KEYS, type GopherSettingKey, type GopherSettings } from '@/lib/gopher/settings'
import { AI_ADDON_NAME } from '@/lib/product'

const MAIN: readonly GopherSettingKey[] = ['recentDays', 'minHomes', 'minSharePct', 'quietDays']

/** Owners, only with the paid add-on (the route answers 404 without it and nothing shows): when an area is worth a suggestion. */
export default function GopherSettingsCard() {
  const [form, setForm] = useState<Record<GopherSettingKey, string> | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const show = (s: GopherSettings) => setForm(Object.fromEntries(GOPHER_SETTING_KEYS.map((k) => [k, String(s[k])])) as Record<GopherSettingKey, string>)
  useEffect(() => {
    void fetch('/api/admin/gopher', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { settings: GopherSettings } | null) => (d ? show(d.settings) : undefined))
      .catch(() => undefined)
  }, [])
  if (!form) return null

  async function save() {
    if (!form) return
    setBusy(true)
    setMsg(null)
    const gopher = Object.fromEntries(GOPHER_SETTING_KEYS.map((k) => [k, form[k].trim() === '' ? null : Number(form[k])]))
    const res = await fetch('/api/admin/gopher', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gopher }) }).catch(() => null)
    const out = (await res?.json().catch(() => null)) as { settings?: GopherSettings; error?: string } | null
    setBusy(false)
    if (!res?.ok || !out?.settings) return setMsg(out?.error ?? 'Could not save')
    show(out.settings)
    setMsg('Saved')
  }

  const field = (k: GopherSettingKey) => (
    <Field key={k} label={GOPHER_SETTING_DEFS[k].label}>
      {(a) => <Input {...a} type="number" inputMode="decimal" min={GOPHER_SETTING_DEFS[k].min} max={GOPHER_SETTING_DEFS[k].max} step="any" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />}
    </Field>
  )
  return (
    <Card className="mt-4 space-y-4 p-4">
      <div>
        <h2 className="text-ui-lg font-semibold text-ink">{AI_ADDON_NAME}: busy areas</h2>
        <p className="text-ui-base text-ink">When work gathers in one area, owners get a suggestion to send marketing there. If your company goes door to door, sales managers get one to send reps. At most one a week each.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">{MAIN.map(field)}</div>
      <details>
        <summary className="flex min-h-tap cursor-pointer items-center text-ui-base font-semibold text-ink">More</summary>
        <div className="grid gap-4 sm:grid-cols-2">{GOPHER_SETTING_KEYS.filter((k) => !MAIN.includes(k)).map(field)}</div>
      </details>
      <div className="flex items-center gap-3">
        <Button onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        {msg ? <span role="status" className="text-ui-base text-ink">{msg}</span> : null}
      </div>
    </Card>
  )
}
