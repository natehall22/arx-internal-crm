'use client'

import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Input, Select } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import type { CostCode } from '@/lib/cost-codes'
import { formatPrice } from '@/lib/format'
import type { BidSection } from '@/lib/trade-bills'
import { api } from './ui'

type Line = BidSection & { use: boolean; pick: string; amount: string }

/**
 * The budget from the approved bid: each section of the quote with our cost, a code and an amount to check, then one Save. A section whose
 * cost is not known starts blank: the customer's price is shown, never put in as the budget.
 */
export default function BidBudgetDialog({ jobId, hasBudget, onClose, onSaved }: { jobId: string; hasBudget: boolean; onClose: () => void; onSaved: () => void }) {
  const [lines, setLines] = useState<Line[] | null>(null)
  const [codes, setCodes] = useState<CostCode[]>([])
  const [said, setSaid] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const url = `/api/ops/jobs/${jobId}/budget/bid`

  useEffect(() => {
    void api<{ sections: BidSection[] | null; codes: CostCode[] }>(url, { cache: 'no-store' }).then((r) => {
      if (!r.ok) return setSaid(r.data.error ?? 'Could not read the bid. Try again.')
      if (!r.data.sections?.length) return setSaid('This job has no approved quote with items on it.')
      setCodes(r.data.codes)
      setLines(r.data.sections.map((s) => ({ ...s, use: true, pick: s.code ?? '', amount: s.costCents === null ? '' : (s.costCents / 100).toFixed(2) })))
    })
  }, [url])

  const set = (i: number, p: Partial<Line>) => setLines((ls) => ls && ls.map((l, j) => (j === i ? { ...l, ...p } : l)))
  const used = (lines ?? []).filter((l) => l.use)
  const save = async () => {
    if (busy) return
    if (used.some((l) => !l.pick || l.amount.trim() === '')) return setError('Each checked line needs a cost code and an amount. Uncheck the ones you don’t want.')
    setBusy(true)
    setError(null)
    const r = await api(url, { method: 'POST', body: JSON.stringify({ lines: used.map((l) => ({ code: l.pick, amount: l.amount })) }) })
    setBusy(false)
    if (!r.ok) return setError(r.data.error ?? 'Could not save')
    toast.success('Budget filled in')
    onSaved()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title="Budget from the bid" description={lines ? `What each part costs you. Check the amounts, then save.${hasBudget ? ' This replaces the budget on the codes you pick.' : ''}` : undefined} showClose>
        {said ? <p role="status" className="text-ui-base text-ink">{said}</p> : !lines ? <p className="text-ui-base text-ink">Reading the bid…</p> : (
          <>
            <ul data-testid="bid-lines" className="divide-y divide-surface-line">
              {lines.map((l, i) => (
                <li key={l.section} className="flex flex-col gap-2 py-2">
                  <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
                    <input type="checkbox" className="h-5 w-5 shrink-0" checked={l.use} onChange={(e) => set(i, { use: e.target.checked })} />
                    <span className="min-w-0 flex-1 break-words font-semibold text-ink">{l.section}</span>
                    <span className="shrink-0 text-ui-sm tabular-nums">Sold for {formatPrice(l.priceCents / 100)}</span>
                  </label>
                  {l.use ? (
                    <div className="grid grid-cols-2 gap-2">
                      <Select aria-label={`Cost code for ${l.section}`} value={l.pick} onChange={(e) => set(i, { pick: e.target.value })}>
                        <option value="">Cost code</option>
                        {codes.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                      </Select>
                      <Input aria-label={`Budget for ${l.section}`} inputMode="decimal" autoComplete="off" placeholder="Your cost" className="tabular-nums" value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
            {lines.some((l) => l.costCents === null) ? <p className="text-ui-sm text-ink">Blank = the cost of some of its items is not known. Type what it should cost you.</p> : null}
            {error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null}
            <DialogFooter><Button loading={busy} disabled={used.length === 0} onClick={() => void save()}>Save budget</Button></DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
