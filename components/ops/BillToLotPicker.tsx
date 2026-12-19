'use client'

import * as React from 'react'

import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui'
import { billToLotMatches, billedOnText, leftText, overBudgetNote, type BillToLotOption } from '@/lib/lot-po-billing'

type View = { available: false } | { available: true; draft: boolean; current: { jobId: string; lotLabel: string; po: string | null } | null; invoicePreTaxCents: number; options: BillToLotOption[]; poRequired: boolean }

const SHOW = 60

/**
 * "Bill to another lot's PO" on an invoice (lot work, a lot job, a lot's mowing visit, a master-invoice member). Shows nothing unless
 * the server says this invoice belongs to a builder with other lots and the person may bill it (no money access, field roles, or the
 * database not updated yet = nothing). Drafts only; a sent invoice shows the line read-only. Never blocks on budget.
 */
export default function BillToLotPicker({ invoiceId, onChanged }: { invoiceId: string; onChanged: () => void }) {
  const [view, setView] = React.useState<View | null>(null)
  const [open, setOpen] = React.useState(false)
  const [q, setQ] = React.useState('')
  const [picked, setPicked] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [msg, setMsg] = React.useState<string | null>(null)

  const load = React.useCallback(async () => {
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/bill-to-lot`, { cache: 'no-store' })
      setView(res.ok ? ((await res.json()) as View) : { available: false })
    } catch {
      setView({ available: false })
    }
  }, [invoiceId])
  React.useEffect(() => {
    void load()
  }, [load])

  if (!view || !view.available) return null
  const { current, draft } = view
  const shown = view.options.filter((o) => billToLotMatches(o, q))
  const pick = view.options.find((o) => o.jobId === picked) ?? null
  const note = pick ? overBudgetNote(pick.budget, view.invoicePreTaxCents) : null

  const save = async (targetJobId: string | null) => {
    if (busy) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/bill-to-lot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetJobId }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg(d.error ?? 'Could not save')
        return
      }
      setOpen(false)
      await load()
      onChanged()
    } catch {
      setMsg('Could not save — check your connection')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mb-6 rounded-ui border border-gray-200 p-4" data-testid="bill-to-lot">
      <p className="text-sm font-semibold text-gray-900">Builder PO</p>
      <p className="mt-1 text-sm text-gray-900" data-testid="bill-to-lot-current">{current ? billedOnText(current.lotLabel, current.po) : 'Billed on this lot’s own PO'}</p>
      {draft ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => { setOpen(true); setQ(''); setPicked(null); setMsg(null) }} data-testid="bill-to-lot-open">
            Bill to another lot’s PO
          </Button>
          {current ? (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void save(null)} data-testid="bill-to-lot-clear">
              Back to its own PO
            </Button>
          ) : null}
        </div>
      ) : null}
      {msg && !open ? <p className="mt-2 text-sm font-semibold text-red-800" role="alert">{msg}</p> : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Bill to another lot’s PO" description="The work stays on the lot where it was done. Only the PO it is billed on changes." showClose>
          <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">
            Find a lot
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Lot, address or PO #" className="min-h-tap rounded-ui border border-surface-line bg-white px-3 text-base text-ink" data-testid="bill-to-lot-search" />
          </label>
          <ul className="flex max-h-72 flex-col overflow-y-auto rounded-ui border border-surface-line" data-testid="bill-to-lot-options">
            {shown.length === 0 ? <li className="px-3 py-2 text-ui-base text-ink">No lots match.</li> : null}
            {shown.slice(0, SHOW).map((o) => (
              <li key={o.jobId} className="border-b border-surface-line last:border-b-0">
                <label className={`flex min-h-tap items-start gap-2 px-3 py-2 text-ui-base text-ink ${view.poRequired && !o.po ? 'bg-gray-100' : ''}`} data-blocked={view.poRequired && !o.po ? 'needs-po' : undefined}>
                  <input type="radio" name="bill-to-lot" className="mt-1 h-5 w-5 shrink-0" disabled={view.poRequired && !o.po} checked={picked === o.jobId} onChange={() => setPicked(o.jobId)} />
                  <span className="min-w-0 flex-1 text-ink">
                    <span className="block break-words font-semibold text-ink">{o.lotLabel}</span>
                    <span className="block break-words text-ui-sm text-ink">{[o.po ? `PO ${o.po}` : view.poRequired ? 'No PO # yet (this builder requires one: add it on that lot first)' : 'No PO #', o.address].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className={`shrink-0 text-ui-sm font-semibold ${o.budget?.leftCents != null && o.budget.leftCents < 0 ? 'text-red-800' : 'text-ink'}`}>{leftText(o.budget)}</span>
                </label>
              </li>
            ))}
          </ul>
          {shown.length > SHOW ? <p className="text-ui-sm text-ink">Showing {SHOW} of {shown.length}. Type to narrow it down.</p> : null}
          {note ? <p className="text-ui-sm font-semibold text-ink" data-testid="bill-to-lot-over">{note}</p> : null}
          {msg ? <p className="text-ui-sm font-semibold text-red-800" role="alert">{msg}</p> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" disabled={busy || !picked} onClick={() => void save(picked)} data-testid="bill-to-lot-save">
              {busy ? 'Saving…' : pick ? `Bill on ${pick.lotLabel}’s PO` : 'Pick a lot'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
