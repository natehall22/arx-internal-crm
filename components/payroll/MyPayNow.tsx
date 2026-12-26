'use client'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDateShort, formatDateWeekday, formatMoney } from '@/lib/format'
import type { MyPaySummary } from '@/lib/my-pay-summary'

/** "Dec 14 to 20", "Nov 30 to Dec 6". */
export function weekWords(start: string, end: string): string {
  return `${formatDateShort(start)} to ${start.slice(0, 7) === end.slice(0, 7) ? Number(end.slice(8, 10)) : formatDateShort(end)}`
}

/**
 * The next check, in the same words wherever it is drawn: an estimate until the office approves the week, then the approved amount.
 * Loading, a failed load and "no pay week yet" each say so; none of them is ever a $0.
 */
export function MyPayNow({ pay, failed, retry, onDark = false }: { pay: MyPaySummary | null; failed: boolean; retry: () => void; onDark?: boolean }) {
  const text = onDark ? 'text-white' : 'text-ink'
  if (failed && !pay) {
    return (
      <div role="alert" className={text}>
        <p className="text-ui-base font-medium">Could not load your pay.</p>
        <Button variant="secondary" className="mt-2" onClick={retry}>Try again</Button>
      </div>
    )
  }
  if (!pay) return <div role="status" aria-label="Loading your pay"><Skeleton className="h-5 w-28" /><Skeleton className="mt-2 h-9 w-40" /><Skeleton className="mt-2 h-5 w-52" /></div>
  const now = pay.current
  if (!now) {
    return (
      <div className={text}>
        <p className="text-ui-lg font-semibold">No pay week is open yet</p>
        <p className="text-ui-sm">Your pay shows here once the office opens the week.</p>
      </div>
    )
  }
  return (
    <div className={text} data-testid="my-pay-now">
      <p className="text-ui-sm font-medium">{now.state === 'approved' ? 'Approved pay' : 'Estimated pay, not approved yet'}</p>
      <p className="text-[2rem] font-semibold leading-[2.5rem] tracking-tight tabular-nums sm:text-[2.25rem] sm:leading-[2.75rem]">{now.amount === 0 && now.state === 'estimate' ? 'Nothing yet' : formatMoney(now.amount)}</p>
      <p className="text-ui-sm">{weekWords(now.weekStart, now.weekEnd)} · payday {formatDateWeekday(now.payDate)}</p>
    </div>
  )
}
