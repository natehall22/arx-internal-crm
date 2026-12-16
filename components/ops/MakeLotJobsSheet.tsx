'use client'

import * as React from 'react'

import { Button, Checkbox, Dialog, DialogContent, DialogFooter } from '@/components/ui'
import type { BoardLot, BoardTrade } from '@/lib/development-board'
import { MAKE_LOT_JOBS_BATCH } from '@/lib/lot-jobs-rules'
import { lotLabel } from '@/lib/properties'

type Result = { made: number; skipped: Array<{ lot: string | null }>; failed: Array<{ lot: string; error: string }>; stopped: string | null }

const lotsWord = (n: number) => `${n} lot${n === 1 ? '' : 's'}`
const nameOf = (l: BoardLot) => lotLabel({ lot: l.lot }) ?? l.address

/**
 * Developments board → Make jobs: pick lots (every Not started lot with no job is ticked), pick the work types, confirm, see what
 * happened. Saves through POST /api/ops/developments/jobs (makeLotJobs: permission, skip lots that already have a job, audit), in
 * batches of 25. Lots that already have a job are not offered (the maker would skip them anyway); the sheet says how many.
 */
export default function MakeLotJobsSheet({ open, onOpenChange, customerId, development, lots, trades, onDone }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  customerId: string
  development: string
  lots: readonly BoardLot[]
  trades: readonly BoardTrade[]
  onDone: () => void
}) {
  const offered = React.useMemo(() => lots.filter((l) => !l.jobId), [lots])
  const withJob = lots.length - offered.length
  const [picked, setPicked] = React.useState<Set<string>>(new Set())
  const [types, setTypes] = React.useState<Set<string>>(new Set())
  const [step, setStep] = React.useState<'pick' | 'confirm' | 'result'>('pick')
  const [busy, setBusy] = React.useState(false)
  const [result, setResult] = React.useState<Result | null>(null)
  const inFlight = React.useRef(false)

  // A fresh open starts from "every Not started lot" and no work type. Only on opening: the board refreshing under the result must not reset it.
  const wasOpen = React.useRef(false)
  React.useEffect(() => {
    if (open && !wasOpen.current) {
      setPicked(new Set(offered.filter((l) => l.stage === 'not_started').map((l) => l.propertyId)))
      setTypes(new Set())
      setStep('pick')
      setResult(null)
    }
    wasOpen.current = open
  }, [open, offered])

  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  }
  const chosenTrades = trades.filter((t) => types.has(t.slug))
  const chosenLots = offered.filter((l) => picked.has(l.propertyId))

  async function make() {
    if (inFlight.current) return // a double tap never sends twice (and the server skips lots that already have a job)
    inFlight.current = true
    setBusy(true)
    const out: Result = { made: 0, skipped: [], failed: [], stopped: null }
    try {
      const ids = chosenLots.map((l) => l.propertyId)
      for (let i = 0; i < ids.length; i += MAKE_LOT_JOBS_BATCH) {
        const res = await fetch('/api/ops/developments/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerId, development, propertyIds: ids.slice(i, i + MAKE_LOT_JOBS_BATCH), trades: chosenTrades.map((t) => t.slug) }),
        }).catch(() => null)
        const d = res ? await res.json().catch(() => ({})) : {}
        if (!res || !res.ok) {
          out.stopped = (d as { error?: string }).error ?? 'Could not reach the server. Check your connection; lots already made stay made.'
          break
        }
        out.made += Array.isArray(d.made) ? d.made.length : 0
        if (Array.isArray(d.skipped)) out.skipped.push(...(d.skipped as Array<{ lot: string | null }>))
        if (Array.isArray(d.failed)) out.failed.push(...(d.failed as Array<{ lot: string; error: string }>))
      }
    } finally {
      inFlight.current = false
      setBusy(false)
      setResult(out)
      setStep('result')
    }
  }

  // The board refreshes when the person closes the sheet, not while it shows the result: a refresh can remount the board (it did in a
  // production build), which would throw the result away before anyone read it.
  const close = () => {
    onOpenChange(false)
    if (result && result.made > 0) onDone()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (busy) return; if (o) onOpenChange(true); else close() }}>
      <DialogContent title={step === 'result' ? 'Jobs made' : `Make jobs · ${development}`} description={step === 'pick' ? 'One job per lot, with a crew for each work type you pick.' : undefined} data-testid="make-jobs-sheet">
        {step === 'pick' ? (
          <>
            <fieldset className="flex flex-col gap-1">
              <legend className="text-ui-base font-bold text-ink">Work types</legend>
              {trades.length === 0 ? <p className="text-ui-base text-ink">No work types are set up. Add them in Settings first.</p> : null}
              {trades.map((t) => (
                <label key={t.slug} className="flex min-h-tap items-center gap-3 text-ui-base text-ink" data-testid="make-jobs-type">
                  <Checkbox checked={types.has(t.slug)} onChange={() => setTypes(toggle(types, t.slug))} />
                  {t.label}
                </label>
              ))}
            </fieldset>
            <fieldset className="flex flex-col gap-1">
              <legend className="flex w-full items-baseline justify-between gap-2 text-ui-base font-bold text-ink">
                <span>Lots ({picked.size} of {offered.length})</span>
              </legend>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={() => setPicked(new Set(offered.map((l) => l.propertyId)))}>All</Button>
                <Button type="button" variant="secondary" size="sm" onClick={() => setPicked(new Set())}>None</Button>
              </div>
              {offered.length === 0 ? <p className="text-ui-base text-ink">Every lot here already has a job.</p> : null}
              <ul className="flex flex-col">
                {offered.map((l) => (
                  <li key={l.propertyId} className="border-t border-surface-line first:border-t-0">
                    <label className="flex min-h-tap items-center gap-3 py-1 text-ui-base text-ink" data-testid="make-jobs-lot">
                      <Checkbox checked={picked.has(l.propertyId)} onChange={() => setPicked(toggle(picked, l.propertyId))} />
                      <span className="min-w-0 break-words">
                        <span className="font-semibold">{nameOf(l)}</span>
                        {l.stage !== 'not_started' ? <span> · {l.stage === 'mowing' ? 'Mowing until sold' : 'Has work'}</span> : null}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {withJob > 0 ? <p className="text-ui-sm text-ink" data-testid="make-jobs-has-job">{lotsWord(withJob)} already {withJob === 1 ? 'has' : 'have'} a job and {withJob === 1 ? 'is' : 'are'} not listed.</p> : null}
            </fieldset>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="button" disabled={chosenLots.length === 0 || chosenTrades.length === 0} onClick={() => setStep('confirm')}>
                Next
              </Button>
            </DialogFooter>
          </>
        ) : null}
        {step === 'confirm' ? (
          <>
            <p className="text-ui-base text-ink" data-testid="make-jobs-confirm">
              Make {chosenLots.length === 1 ? '1 job' : `${chosenLots.length} jobs`} in {development}, each with: <span className="font-semibold">{chosenTrades.map((t) => t.label).join(', ')}</span>.
            </p>
            <p className="text-ui-sm text-ink">No dates or crews are set yet. Schedule each crew from the board.</p>
            <DialogFooter>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setStep('pick')}>Back</Button>
              <Button type="button" disabled={busy} onClick={() => void make()} data-testid="make-jobs-go">
                {busy ? 'Making jobs…' : `Make ${chosenLots.length === 1 ? '1 job' : `${chosenLots.length} jobs`}`}
              </Button>
            </DialogFooter>
          </>
        ) : null}
        {step === 'result' && result ? (
          <>
            <p className="text-ui-base font-semibold text-ink" role="status" data-testid="make-jobs-result">
              {result.made === 1 ? '1 job made.' : `${result.made} jobs made.`}
              {result.skipped.length > 0 ? ` ${lotsWord(result.skipped.length)} skipped: already had a job or not found.` : ''}
            </p>
            {result.stopped ? <p className="text-ui-base font-semibold text-red-800" role="alert">{result.stopped}</p> : null}
            {result.failed.length > 0 ? (
              <ul className="flex flex-col gap-1" data-testid="make-jobs-failed">
                {result.failed.map((f, i) => (
                  <li key={i} className="break-words text-ui-base text-ink">
                    <span className="font-semibold">{f.lot}:</span> {f.error}
                  </li>
                ))}
              </ul>
            ) : null}
            <DialogFooter>
              <Button type="button" onClick={close} data-testid="make-jobs-done">Done</Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
