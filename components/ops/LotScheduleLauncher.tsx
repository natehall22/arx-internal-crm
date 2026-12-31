'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as React from 'react'

import ScheduleJobModal, { fetchScheduleSubs, type ScheduleTrade, type SubContractor } from '@/components/ops/ScheduleJobModal'
import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui'
import { tradeLabel, type OrgTradeOption } from '@/lib/org-trades'

/** `workOrderId` left out = "this job's one unscheduled crew"; with none or several the job page opens instead. */
export type ScheduleTarget = { jobId: string; workOrderId?: string; lotName: string }

type TradeRow = { id: string; trade: string; status: string; scheduled_date: string | null; scheduled_time_start: string | null; install_days: number | null; sub?: { id: string } | null }

/**
 * Developments board → one lot's crew, and the Jobs board's Schedule button: opens the EXISTING ScheduleJobModal (which saves through the one assign route,
 * POST /api/ops/install-schedule/assign → assignInstallTradeAsStaff). The crew row is read fresh from the job's crews list
 * (GET /api/ops/jobs/[id]/trades, the job page's own reader) so the modal starts from what is saved now, not from the page load.
 */
export default function LotScheduleLauncher({ target, onClose, onSaved, from }: { target: ScheduleTarget; onClose: () => void; onSaved: () => void; /** The Developments board asks the server for its own stricter gate. */ from?: 'development_board' }) {
  const router = useRouter()
  const [trade, setTrade] = React.useState<ScheduleTrade | null>(null)
  const [subs, setSubs] = React.useState<SubContractor[]>([])
  const [error, setError] = React.useState<string | null>(null)
  const [rollToday, setRollToday] = React.useState<string | null>(null)

  React.useEffect(() => {
    let live = true
    void (async () => {
      const [res, list] = await Promise.all([fetch(`/api/ops/jobs/${target.jobId}/trades`, { cache: 'no-store' }).catch(() => null), fetchScheduleSubs()])
      const data = res ? await res.json().catch(() => null) : null
      if (!live) return
      if (!res || !res.ok) return setError(data?.error || 'Could not load this crew. Try again, or open the job.')
      const rows = (data?.trades ?? []) as TradeRow[]
      let row = rows.find((t) => t.id === target.workOrderId)
      if (!target.workOrderId) {
        const open = rows.filter((t) => t.status !== 'completed' && !t.scheduled_date)
        if (open.length !== 1) {
          onClose()
          router.push(`/ops/jobs/${target.jobId}#job-trades`)
          return
        }
        row = open[0]
      }
      if (!row) return setError('This crew is no longer on the job. Refresh the board.')
      if (row.status === 'completed') return setError('This crew is already done. Open the job to reopen it.')
      setSubs(list ?? [])
      setRollToday(typeof data?.roll_today === 'string' ? data.roll_today : null)
      setTrade({
        id: row.id,
        trade: row.trade,
        label: tradeLabel(row.trade, (Array.isArray(data?.orgTrades) ? data.orgTrades : []) as OrgTradeOption[]),
        scheduled_date: row.scheduled_date,
        scheduled_time_start: row.scheduled_time_start,
        install_days: row.install_days,
        assigned_sub_id: row.sub?.id ?? null,
      })
    })()
    return () => {
      live = false
    }
    // Read once per crew asked for; onClose / router are new on every parent render and must not read it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.jobId, target.workOrderId])

  if (trade) return <ScheduleJobModal trade={trade} jobLabel={target.lotName} subs={subs} onClose={onClose} onSave={onSaved} from={from} rollToday={rollToday} />
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={target.lotName} description={error ? undefined : 'Loading the crew…'}>
        {error ? (
          <p className="text-ui-base font-semibold text-ink" role="alert" data-testid="schedule-load-error">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Link href={`/ops/jobs/${target.jobId}`} className="inline-flex min-h-tap items-center justify-center rounded-ui border border-surface-line px-4 text-ui-base font-semibold text-brand-800 underline">
            Open the job
          </Link>
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
