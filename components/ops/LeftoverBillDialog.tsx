'use client'

import * as React from 'react'

import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui'
import type { LotWorkLine } from '@/lib/lot-work'
import { MAX_LEFTOVER_NOTE } from '@/lib/lot-po-billing'
import { unitLabel } from '@/lib/price-list'

const money = (c: number | null) => (c == null ? '' : (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' }))

/**
 * "Bill leftover from PO": pick un-invoiced items on this lot's PO (e.g. 4 pallets of sod sold but not laid), set the quantity the builder
 * will pay, and say what real work it covers. The note is staff-only (never on the customer's invoice). Makes ONE draft invoice through
 * the same lot-work invoice door as "Bill this work".
 */
export default function LeftoverBillDialog({ open, onOpenChange, jobId, lines, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; jobId: string; lines: readonly LotWorkLine[]; onDone: (msg: string) => void }) {
  const free = lines.filter((l) => !l.invoiceId)
  const [picked, setPicked] = React.useState<Record<string, string>>({})
  const [note, setNote] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [msg, setMsg] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (open) {
      setPicked({})
      setNote('')
      setMsg(null)
    }
  }, [open])
  const ids = Object.keys(picked)
  const send = async () => {
    if (busy) return
    setBusy(true)
    setMsg(null)
    try {
      const qty = Object.fromEntries(ids.map((id) => [id, Number(picked[id])]))
      const res = await fetch(`/api/ops/jobs/${jobId}/invoices`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice_kind: 'lot_work', line_ids: ids, qty, internal_note: note }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg(d.error ?? 'Could not make the invoice')
        return
      }
      onOpenChange(false)
      onDone('Draft invoice made with the leftover items. Open Money to send it.')
    } catch {
      setMsg('Could not make the invoice — check your connection')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Bill leftover from PO" description="Bill items on this lot’s PO that were not used, to cover other work the builder approved." showClose>
        {free.length === 0 ? <p className="text-ui-base text-ink">Nothing on this lot is left to bill.</p> : null}
        <ul className="flex max-h-72 flex-col overflow-y-auto rounded-ui border border-surface-line" data-testid="leftover-lines">
          {free.map((l) => {
            const on = l.id in picked
            return (
              <li key={l.id} className="flex flex-col gap-2 border-b border-surface-line px-3 py-2 last:border-b-0">
                <label className="flex min-h-tap items-start gap-2 text-ui-base text-ink">
                  <input
                    type="checkbox"
                    className="mt-1 h-5 w-5 shrink-0"
                    checked={on}
                    onChange={() =>
                      setPicked((p) => {
                        const n = { ...p }
                        if (on) delete n[l.id]
                        else n[l.id] = String(l.qty)
                        return n
                      })
                    }
                  />
                  <span className="min-w-0 flex-1 text-ink">
                    <span className="block break-words font-semibold text-ink">{l.description}</span>
                    <span className="block text-ui-sm text-ink">
                      On the PO: {l.qty} {l.unit ? unitLabel(l.unit) : ''}
                      {l.unitPriceCents != null ? ` · ${money(l.unitPriceCents)} each` : ''}
                    </span>
                  </span>
                </label>
                {on ? (
                  <label className="flex items-center gap-2 pl-7 text-ui-sm font-semibold text-ink">
                    Quantity to bill (up to {l.qty})
                    <input inputMode="decimal" value={picked[l.id]} onChange={(e) => setPicked((p) => ({ ...p, [l.id]: e.target.value }))} className="min-h-tap w-24 rounded-ui border border-surface-line bg-white px-3 text-base text-ink" data-testid="leftover-qty" />
                  </label>
                ) : null}
              </li>
            )
          })}
        </ul>
        <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">
          What real work does this cover? (staff only, never on the invoice)
          <textarea value={note} maxLength={MAX_LEFTOVER_NOTE} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Covers extra mowing on lot 190, approved by the super" className="rounded-ui border border-surface-line bg-white px-3 py-2 text-base text-ink" data-testid="leftover-note" />
        </label>
        {msg ? <p className="text-ui-sm font-semibold text-red-800" role="alert">{msg}</p> : null}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" disabled={busy || ids.length === 0 || note.trim().length < 3} onClick={() => void send()} data-testid="leftover-save">
            {busy ? 'Making…' : `Bill ${ids.length} item${ids.length === 1 ? '' : 's'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
