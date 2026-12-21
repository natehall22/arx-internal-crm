'use client'

import { useEffect, useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { confirmDialog } from '@/components/ui/confirm-dialog'

type S = { templateId: string | null; subId: string | null; weekdays: number[]; maxPerDay: number; priceCents: number; terms: string }
type Choice = { id: string; name: string }

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/**
 * Settings → Jobs & plans → Soft wash at the door (owners). Route /api/admin/soft-wash (lib/soft-wash.ts). Reps sell from the canvass
 * map once a plan type is picked; the sub is optional (none = visits stay unassigned for the office). Open days come from the work days
 * and washes a day.
 */
export default function SoftWashSettingsCard() {
  const [s, setS] = useState<S | null>(null)
  const [templates, setTemplates] = useState<Choice[]>([])
  const [subs, setSubs] = useState<Choice[]>([])
  const [busy, setBusy] = useState(false)
  const [price, setPrice] = useState('300')
  const [max, setMax] = useState('3')
  const [terms, setTerms] = useState('')
  const [unassigned, setUnassigned] = useState<number | null>(null)

  function fill(d: { settings?: S; templates?: Choice[]; subs?: Choice[]; unassignedUpcoming?: number | null }) {
    if (!d.settings) return
    setUnassigned(d.unassignedUpcoming ?? null)
    setS(d.settings)
    if (d.templates) setTemplates(d.templates)
    if (d.subs) setSubs(d.subs)
    setPrice(String(d.settings.priceCents / 100))
    setMax(String(d.settings.maxPerDay))
    setTerms(d.settings.terms)
  }
  useEffect(() => {
    void fetch('/api/admin/soft-wash', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) fill(d) })
      .catch(() => null)
  }, [])

  async function save(patch: Record<string, unknown>) {
    setBusy(true)
    const res = await fetch('/api/admin/soft-wash', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ softWash: patch }) }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { settings?: S; templates?: Choice[]; subs?: Choice[]; unassignedUpcoming?: number | null; assigned?: number | null; error?: string }) : null
    setBusy(false)
    if (!res?.ok || !data?.settings) return toast.error(data?.error || 'Could not save')
    fill(data)
    toast.success(data.assigned ? `Saved · ${data.assigned} upcoming ${data.assigned === 1 ? 'wash' : 'washes'} moved to the sub` : 'Saved')
  }

  async function pickSub(id: string | null) {
    const name = subs.find((c) => c.id === id)?.name ?? 'the sub'
    if (id && unassigned && !(await confirmDialog({ title: `${unassigned} upcoming ${unassigned === 1 ? 'wash' : 'washes'} will go to ${name}`, description: 'Washes with no crew yet move to their crew list now. Washes already on a crew stay where they are.', confirmLabel: 'Pick this sub' }))) return
    await save({ subId: id })
  }

  if (!s) return null
  const input = 'mt-1 min-h-[44px] w-full rounded-ui border border-gray-300 bg-white px-3 text-base text-[#2c2c2a]'
  return (
    <Card>
      <CardHeader>
        <CardTitle>Soft wash at the door</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-[#2c2c2a]">
        <p className="text-base">Reps sell a one-visit soft wash from a house on the canvass map. The customer signs with a finger on the rep&apos;s phone and the wash goes on your soft wash sub&apos;s crew list (or waits on the Visits board for the office to assign it). Payment is due after the wash.</p>{/* roofing-ok: soft wash is sold only with door knocking on (softWashGate) */}
        <label className="text-sm">Plan type (billed per visit, takes a typed price)
          <select className={input} value={s.templateId ?? ''} disabled={busy} onChange={(e) => void save({ templateId: e.target.value || null })}>
            <option value="">Pick a plan type</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        {templates.length === 0 ? <p className="text-sm">Add a plan type named “Soft wash” under Service plans first, used for nothing else (billed per visit, “allow a custom price” on).</p> : null}
        <label className="text-sm">Soft wash sub (optional)
          <select className={input} value={s.subId ?? ''} disabled={busy} onChange={(e) => void pickSub(e.target.value || null)}>
            <option value="">No sub yet</option>
            {subs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        {s.subId ? null : <p className="text-sm">No sub yet — visits stay unassigned and the office assigns them.{unassigned ? ` ${unassigned} upcoming ${unassigned === 1 ? 'wash is' : 'washes are'} waiting for a crew.` : ''}</p>}
        <fieldset>
          <legend className="text-sm">Wash days (reps can only book these days)</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {DAYS.map((d, i) => {
              const on = s.weekdays.includes(i)
              return (
                <Button key={d} variant={on ? 'primary' : 'secondary'} aria-pressed={on} className="min-h-[44px] min-w-[56px]" disabled={busy || (on && s.weekdays.length === 1)} onClick={() => void save({ weekdays: on ? s.weekdays.filter((x) => x !== i) : [...s.weekdays, i] })}>
                  {d}
                </Button>
              )
            })}
          </div>
        </fieldset>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-sm">Washes a day (most that can be booked on one day)
            <input type="number" inputMode="numeric" min="1" max="20" step="1" className={input} value={max} onChange={(e) => setMax(e.target.value)} />
          </label>
          <label className="text-sm">Standard price ($) — reps can only go up for big houses
            <input type="number" inputMode="decimal" min="1" step="1" className={input} value={price} onChange={(e) => setPrice(e.target.value)} />
          </label>
        </div>
        <label className="text-sm">Agreement terms the customer signs
          <textarea rows={4} maxLength={1500} className={`${input} py-2`} value={terms} onChange={(e) => setTerms(e.target.value)} />
        </label>
        <Button className="min-h-[44px]" disabled={busy} onClick={() => void save({ maxPerDay: Number(max), priceCents: Math.round(Number(price || 0) * 100), terms })}>Save</Button>
      </CardContent>
    </Card>
  )
}
