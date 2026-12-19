'use client'

import * as React from 'react'

import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui'
import type { BoardLot } from '@/lib/development-board'
import { budgetChipText, budgetLineText, type LotBudget } from '@/lib/lot-budget'
import { lotLabel } from '@/lib/properties'

const TONE: Record<'low' | 'over', string> = {
  low: 'border-amber-600 bg-amber-100 text-ink',
  over: 'border-red-700 bg-red-100 text-ink',
}

/** A warning chip (Budget low / Over budget). Nothing for ok or unknown budgets. */
export function BudgetChip({ budget, children }: { budget: Pick<LotBudget, 'status'> | null | undefined; children?: React.ReactNode }) {
  const words = budgetChipText(budget?.status)
  if (!words || (budget?.status !== 'low' && budget?.status !== 'over')) return null
  return (
    <span className={`inline-flex min-h-[1.75rem] items-center rounded-full border px-3 text-ui-sm font-semibold ${TONE[budget.status]}`} data-testid="budget-chip" data-status={budget.status}>
      {children ?? words}
    </span>
  )
}

/** "Budget $X · Billed $Y · Left $Z" + chip. Nothing when the budget is not known (or the person may not see dollars). Information only. */
export function LotBudgetText({ budget }: { budget: LotBudget | null | undefined }) {
  const line = budgetLineText(budget)
  if (!line) return null
  return (
    <span className="flex flex-wrap items-center gap-1 text-ui-sm font-normal text-ink" data-testid="lot-budget">
      <span>{line}</span>
      <BudgetChip budget={budget} />
    </span>
  )
}

/** The development header count ("3 lots low on budget · 1 over budget"), amber, or red when any lot is over. */
export function BudgetCountChip({ text, lots }: { text: string; lots: readonly BoardLot[] }) {
  if (!text) return null
  const over = lots.some((l) => l.budget?.status === 'over')
  return <BudgetChip budget={{ status: over ? 'over' : 'low' }}>{text}</BudgetChip>
}

/** Set the builder's budget on one lot or the same budget on several ticked lots of a development (blank is never sent as $0). */
export function BudgetDialog({ open, onOpenChange, development, lots, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; development: string; lots: readonly BoardLot[]; onDone: () => void }) {
  const withJob = lots.filter((l) => l.jobId)
  const [picked, setPicked] = React.useState<Set<string>>(new Set())
  const [amount, setAmount] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [msg, setMsg] = React.useState<string | null>(null)
  const [saved, setSaved] = React.useState<string | null>(null)
  // Refresh only when the dialog closes (a refresh under the shown result can re-mount and drop it).
  const changed = React.useRef(false)
  const setOpen = (o: boolean) => {
    onOpenChange(o)
    if (!o && changed.current) {
      changed.current = false
      onDone()
    }
  }
  React.useEffect(() => {
    if (open) {
      setPicked(new Set())
      setAmount('')
      setMsg(null)
      setSaved(null)
    }
  }, [open])
  const toggle = (id: string) => setPicked((p) => {
    const n = new Set(p)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    return n
  })
  const all = picked.size === withJob.length && withJob.length > 0
  const send = async (budget: string | null) => {
    if (busy) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/api/ops/developments/budget', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobIds: Array.from(picked), budget }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) setMsg(d.error ?? 'Could not save')
      else {
        const n = Number(d.updated) || 0
        setSaved(budget == null ? `Budget cleared on ${n} lot${n === 1 ? '' : 's'}.` : `Budget set on ${n} lot${n === 1 ? '' : 's'}.`)
        changed.current = true
      }
    } catch {
      setMsg('Could not save — check your connection')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent title="Builder budget" description={saved ? undefined : `The builder’s budget for each lot’s PO in ${development}. For tracking only: it never stops work or billing.`}>
        {saved ? (
          <>
            <p className="text-ui-base font-semibold text-ink" role="status" data-testid="budget-saved">{saved}</p>
            <DialogFooter>
              <Button type="button" onClick={() => setOpen(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">
              Budget per lot ($)
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="2500" className="min-h-tap rounded-ui border border-surface-line bg-white px-3 text-base text-ink" data-testid="budget-input" />
            </label>
            <label className="flex min-h-tap items-center gap-2 text-ui-base font-semibold text-ink">
              <input type="checkbox" className="h-5 w-5" checked={all} onChange={() => setPicked(all ? new Set() : new Set(withJob.map((l) => l.jobId as string)))} />
              All {withJob.length} lots with a job
            </label>
            <ul className="flex max-h-64 flex-col overflow-y-auto rounded-ui border border-surface-line" data-testid="budget-lots">
              {withJob.map((l) => (
                <li key={l.propertyId} className="border-b border-surface-line last:border-b-0">
                  <label className="flex min-h-tap items-center gap-2 px-3 py-1 text-ui-base text-ink">
                    <input type="checkbox" className="h-5 w-5 shrink-0" checked={picked.has(l.jobId as string)} onChange={() => toggle(l.jobId as string)} />
                    <span className="min-w-0 flex-1 break-words text-ink">{lotLabel({ lot: l.lot }) ?? l.address}</span>
                    <span className="shrink-0 text-ui-sm">{l.budget?.budgetCents != null ? (l.budget.budgetCents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : 'No budget'}</span>
                  </label>
                </li>
              ))}
            </ul>
            {msg ? <p className="text-ui-sm font-semibold text-red-800" role="alert">{msg}</p> : null}
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => void send(null)} disabled={busy || picked.size === 0}>
                Clear budget
              </Button>
              <Button type="button" onClick={() => void send(amount)} disabled={busy || picked.size === 0 || !amount.trim()} data-testid="budget-save">
                {busy ? 'Saving…' : `Set on ${picked.size} lot${picked.size === 1 ? '' : 's'}`}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
