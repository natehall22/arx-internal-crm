'use client'

import { Check } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDateShort, formatDateWeekday, formatMoney } from '@/lib/format'
import type { MyPaySummary } from '@/lib/my-pay-summary'

/** "Dec 14 to 20", "Nov 30 to Dec 6". */
export function weekWords(start: string, end: string): string {
  return `${formatDateShort(start)} to ${start.slice(0, 7) === end.slice(0, 7) ? Number(end.slice(8, 10)) : formatDateShort(end)}`
}

/**
 * The current check. An estimate ("About $3,300", yellow pill) never looks like approved pay ("$3,300.00", green pill). Loading, a failed
 * load, "nothing yet" and "no pay week yet" each say so; none of them is ever a $0.
 */
export function MyPayNow({ pay, failed, retry }: { pay: MyPaySummary | null; failed: boolean; retry: () => void }) {
  if (failed && !pay) {
    return (
      <div role="alert" className="text-ink">
        <p className="text-ui-base font-medium">Could not load your pay.</p>
        <Button variant="secondary" className="mt-2" onClick={retry}>Try again</Button>
      </div>
    )
  }
  if (!pay) return <div role="status" aria-label="Loading your pay"><Skeleton className="h-7 w-48" /><Skeleton className="mt-2 h-9 w-40" /><Skeleton className="mt-2 h-5 w-52" /></div>
  const now = pay.current
  if (!now) {
    return (
      <div className="text-ink">
        <p className="text-ui-lg font-semibold">No pay week is open yet</p>
        <p className="text-ui-sm">Your pay shows here once the office opens the week.</p>
      </div>
    )
  }
  const estimate = now.state === 'estimate'
  const nothing = now.amount === 0
  const day = formatDateWeekday(now.payDate)
  return (
    <div className="text-ink" data-testid="my-pay-now">
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
        <p className="text-ui-base font-medium">{nothing ? 'This pay week' : estimate ? 'Estimated pay' : 'Your pay'}</p>
        {nothing ? null : estimate ? <Badge tone="warning">Not approved yet</Badge> : <Badge tone="success" className="before:hidden"><Check aria-hidden="true" className="h-4 w-4" strokeWidth={2.25} />Approved</Badge>}
      </div>
      <p className="mt-0.5 text-[2.25rem] font-semibold leading-[2.75rem] tracking-tight tabular-nums">{nothing ? (estimate ? 'Nothing yet' : 'Nothing this time') : estimate ? `About ${formatMoney(now.amount, { whole: true })}` : formatMoney(now.amount)}</p>
      <p className="mt-0.5 text-ui-base font-semibold">{!estimate || (nothing && !now.paydayPassed) ? `Payday ${day}` : now.paydayPassed ? `Payday was ${day}. Waiting for approval.` : `Expected ${day}`}</p>
      <p className="text-ui-sm">For work {weekWords(now.weekStart, now.weekEnd)}</p>
    </div>
  )
}
