'use client'

import { useCallback, useEffect, useState } from 'react'

import { Badge, Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { dollars, subOwedTotals, washDayLabel } from '@/lib/soft-wash'

type Row = { visitId: string; washDay: string | null; subId: string | null; subName: string | null; customerName: string | null; owedCents: number; customerPaid: boolean; paidAt: string | null; needsShare?: true }
type View = { on: boolean; notReady?: boolean; rows: Row[]; crews?: Array<{ id: string; name: string }> }

/**
 * Settings → Jobs & plans → Soft wash sub owed (owners; route /api/admin/soft-wash/sub-owed, lib/soft-wash-money.ts). The sub's
 * 50% of each done wash, worked out by code when the visit is done. "Mark paid" records that you paid the sub (once, audited).
 * Hidden for everyone else (the route answers 403) and when soft wash is off with nothing on the list.
 */
export default function SoftWashSubOwedCard() {
  const [view, setView] = useState<View | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  /** "Needs a share decision": the crew picked per wash ('' = not picked, 'none' = nobody is owed). */
  const [who, setWho] = useState<Record<string, string>>({})

  const load = useCallback(() => {
    void fetch('/api/admin/soft-wash/sub-owed', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setView(d as View | null))
      .catch(() => null)
  }, [])
  useEffect(load, [load])

  async function markPaid(r: Row) {
    if (!(await confirmDialog({ title: `Mark ${dollars(r.owedCents)} paid to ${r.subName ?? 'the sub'}?`, description: 'Only records that you paid them. No money moves from here.', confirmLabel: 'Mark paid' }))) return
    setBusy(r.visitId)
    const res = await fetch('/api/admin/soft-wash/sub-owed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visitId: r.visitId }) }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : null
    setBusy(null)
    if (!res?.ok) return toast.error(data?.error || 'Could not save')
    toast.success('Marked paid')
    load()
  }

  async function setShare(r: Row) {
    const pick = who[r.visitId] ?? ''
    if (!pick) return toast.error('Pick who did this wash')
    const crewName = pick === 'none' ? null : view?.crews?.find((c) => c.id === pick)?.name ?? 'that crew'
    if (!(await confirmDialog({ title: crewName ? `${crewName} did this wash?` : 'Nobody is owed for this wash?', description: crewName ? 'An outside sub is owed 50% of the wash; your own crew is owed nothing. This is saved once.' : 'Nothing will be owed to a sub for this wash. This is saved once.', confirmLabel: 'Save' }))) return
    setBusy(r.visitId)
    const res = await fetch('/api/admin/soft-wash/sub-owed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visitId: r.visitId, action: 'set_share', crewId: pick === 'none' ? null : pick }) }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { error?: string; owedCents?: number }) : null
    setBusy(null)
    if (!res?.ok) return toast.error(data?.error || 'Could not save')
    toast.success(data?.owedCents ? `Saved · ${dollars(data.owedCents)} owed` : 'Saved · nothing owed')
    load()
  }

  if (!view || (!view.on && view.rows.length === 0)) return null
  const decide = view.rows.filter((r) => r.needsShare)
  const owed = view.rows.filter((r) => !r.paidAt && !r.needsShare)
  const total = owed.reduce((s, r) => s + r.owedCents, 0)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Soft wash sub owed</CardTitle>
        {owed.length ? <Badge tone="warning">{dollars(total)} owed</Badge> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-[#2c2c2a]">
        <p className="text-base">The sub a wash is scheduled to earns 50% of it, worked out when it is marked Done. Washes done by your own crew owe nothing. Mark it paid once you pay them.</p>
        {subOwedTotals(view.rows).length > 0 ? (
          <ul className="flex flex-col gap-1">
            {subOwedTotals(view.rows).map((t) => (
              <li key={t.subId ?? 'none'} className="text-base font-semibold">{t.subName}: {dollars(t.owedCents)} owed ({t.washes} {t.washes === 1 ? 'wash' : 'washes'})</li>
            ))}
          </ul>
        ) : null}
        {decide.length ? (
          <div className="flex flex-col gap-2 rounded-ui border border-amber-300 bg-amber-50 p-3">
            <p className="text-base font-semibold">Needs a share decision ({decide.length})</p>
            <p className="text-sm">These washes are done, but the crew could not be read when they were marked Done, so nothing was worked out. Pick who did each one.</p>
            <ul className="divide-y divide-amber-200">
              {decide.map((r) => (
                <li key={r.visitId} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <p className="min-w-0 text-base">{r.customerName ?? 'Customer'} · {r.washDay ? washDayLabel(r.washDay) : 'Wash day not set'}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <select aria-label="Who did it" className="min-h-tap rounded-ui border border-gray-300 bg-white px-3 text-base text-[#2c2c2a]" value={who[r.visitId] ?? ''} onChange={(e) => setWho({ ...who, [r.visitId]: e.target.value })}>
                      <option value="">Who did it?</option>
                      {(view.crews ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      <option value="none">Nobody is owed</option>
                    </select>
                    <Button className="min-h-tap" loading={busy === r.visitId} onClick={() => void setShare(r)}>Save</Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {view.notReady ? <p className="text-base">Not ready yet: a database update is waiting to be applied.</p> : null}
        {!view.notReady && view.rows.filter((r) => !r.needsShare).length === 0 ? <p className="text-base">Nothing owed yet.</p> : null}
        <ul className="divide-y divide-gray-200">
          {view.rows.filter((r) => !r.needsShare).map((r) => (
            <li key={r.visitId} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-base font-semibold">{r.customerName ?? 'Customer'} · {dollars(r.owedCents)}</p>
                <p className="text-sm">
                  {r.washDay ? washDayLabel(r.washDay) : 'Wash day not set'}
                  {r.subName ? ` · ${r.subName}` : ''} · {r.customerPaid ? 'Customer paid' : 'Customer not paid yet'}
                </p>
              </div>
              {r.paidAt ? (
                <Badge tone="success">Paid</Badge>
              ) : (
                <Button className="min-h-tap" loading={busy === r.visitId} onClick={() => void markPaid(r)}>
                  Mark paid
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
