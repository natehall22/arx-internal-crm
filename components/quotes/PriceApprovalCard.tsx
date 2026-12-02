'use client'

import { useCallback, useEffect, useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'

type Status = {
  lockOn: boolean
  state: 'none' | 'needed' | 'approved' | 'voided'
  requestedAt: string | null
  approvedAt: string | null
  mayApprove: boolean
  fingerprint: string | null
  timeZone: string
  settings: { repBandPercent: number }
  assessment: { listTotalCents: number; quotedNetCents: number; belowPercent: number; typedCount: number; exceedsRepLimit: boolean; changes: Array<{ name: string; listCents: number; priceCents: number; reason: string; belowPercent: number }> }
  log: Array<{ id: string; kind: string; lineName: string | null; listCents: number | null; newCents: number | null; belowPercent: number | null; reason: string | null; at: string; byName: string | null }>
}

const money = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** A stored time, shown in the COMPANY's time zone (never the browser's or the server's). */
function when(iso: string, timeZone: string, withTime: boolean): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric', ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}) }).format(new Date(iso))
  } catch {
    return new Date(iso).toISOString().slice(0, 10)
  }
}
const KIND: Record<string, string> = { override: 'Price changed', discount: 'Discount', approved: 'Approved', sent_back: 'Sent back' }

/**
 * Price lock (Settings → Quotes → Price lock): where a quote priced below the rep's limit asks an owner, and where the owner approves it
 * or sends it back. Shows nothing when the lock is off. Rules: lib/quote-pricing.ts; route /api/proposals/[id]/price-approval.
 */
export default function PriceApprovalCard({ proposalId, onChange }: { proposalId: string; onChange?: () => void }) {
  const [s, setS] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [back, setBack] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/proposals/${proposalId}/price-approval`, { cache: 'no-store' }).catch(() => null)
    if (res?.ok) setS((await res.json()) as Status)
  }, [proposalId])
  useEffect(() => { void load() }, [load])

  async function act(action: 'request' | 'approve' | 'send_back') {
    setBusy(true)
    const res = await fetch(`/api/proposals/${proposalId}/price-approval`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, note, fingerprint: s?.fingerprint ?? undefined }) }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { error?: string; status?: Status; mayApprove?: boolean }) : null
    setBusy(false)
    if (!res?.ok) return toast.error(data?.error || 'Could not do that')
    if (data?.status) setS({ ...data.status, mayApprove: data.mayApprove === true })
    setBack(false)
    setNote('')
    toast.success(action === 'request' ? 'Asked the owners and admins' : action === 'approve' ? 'Approved' : 'Sent back')
    onChange?.()
  }

  if (!s || !s.lockOn) return null
  const a = s.assessment
  const heading = s.state === 'needed' ? 'Needs an owner or admin OK before it goes out' : s.state === 'voided' ? 'Changed since the owner approved it' : s.state === 'approved' ? 'Price approved by an owner' : 'Price is within your limit'
  const tone = s.state === 'needed' || s.state === 'voided' ? 'border-amber-300 bg-amber-50' : 'border-green-300 bg-green-50'
  const waiting = s.state === 'needed' || s.state === 'voided'

  return (
    <Card>
      <CardHeader>
        <CardTitle>Price check</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className={`rounded-lg border p-3 ${tone}`}>
          <p className="text-base font-semibold text-gray-900">{heading}</p>
          <p className="mt-1 text-sm text-gray-800">
            Price book {money(a.listTotalCents)} · Quoted {money(a.quotedNetCents)}
            {a.belowPercent > 0 ? ` · ${a.belowPercent}% below (limit ${s.settings.repBandPercent}%)` : ''}
          </p>
          {a.typedCount > 0 ? <p className="mt-1 text-sm text-gray-800">{a.typedCount} line{a.typedCount === 1 ? '' : 's'} not from the price book.</p> : null}
          {s.state === 'needed' && s.requestedAt ? <p className="mt-1 text-sm text-gray-800">Asked on {when(s.requestedAt, s.timeZone, true)}.</p> : null}
        </div>

        {a.changes.length > 0 && (
          <ul className="flex flex-col gap-2">
            {a.changes.map((c, i) => (
              <li key={i} className="rounded-lg border border-gray-200 p-2 text-sm text-gray-900">
                <span className="font-medium">{c.name}</span>: {money(c.listCents)} → {money(c.priceCents)}
                {c.belowPercent > 0 ? ` (${c.belowPercent}% below)` : ''}
                {c.reason ? <span className="block text-gray-800">Reason: {c.reason}</span> : null}
              </li>
            ))}
          </ul>
        )}

        {waiting && !s.mayApprove && (
          <Button className="min-h-[44px]" disabled={busy || (s.state === 'needed' && !!s.requestedAt)} onClick={() => act('request')}>
            {s.state === 'needed' && s.requestedAt ? 'Asked — waiting for an owner or admin' : 'Ask owner to approve'}
          </Button>
        )}
        {waiting && s.mayApprove && (
          <div className="flex flex-col gap-2">
            <Button className="min-h-[44px]" disabled={busy} onClick={() => act('approve')}>Approve</Button>
            {back ? (
              <>
                <label className="text-sm text-gray-800">
                  What should change?
                  <input type="text" maxLength={300} className="mt-1 min-h-[44px] w-full rounded-lg border border-gray-300 px-3 text-base" value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
                <Button variant="secondary" className="min-h-[44px]" disabled={busy || !note.trim()} onClick={() => act('send_back')}>Send back</Button>
              </>
            ) : (
              <Button variant="secondary" className="min-h-[44px]" disabled={busy} onClick={() => setBack(true)}>Send back…</Button>
            )}
          </div>
        )}

        {s.log.length > 0 && (
          <details>
            <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-medium text-gray-900">Price history ({s.log.length})</summary>
            <ul className="flex flex-col gap-1 text-sm text-gray-800">
              {s.log.map((l) => (
                <li key={l.id}>
                  {when(l.at, s.timeZone, false)} · {KIND[l.kind] ?? l.kind}
                  {l.lineName ? ` · ${l.lineName}` : ''}
                  {l.listCents != null && l.newCents != null ? ` · ${money(l.listCents)} → ${money(l.newCents)}` : ''}
                  {l.reason ? ` · ${l.reason}` : ''}
                  {l.byName ? ` · ${l.byName}` : ''}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  )
}
