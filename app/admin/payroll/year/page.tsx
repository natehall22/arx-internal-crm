export const dynamic = 'force-dynamic'

import Link from 'next/link'
import { notFound } from 'next/navigation'

import PayYearClient from '@/components/payroll/PayYearClient'
import { PageShell } from '@/components/ui/page-shell'
import { isPayWeekEnabled } from '@/lib/payroll-flag'

/** What each person was paid in a year, W-2 and 1099 apart. (The access gate is app/admin/payroll/layout.tsx.) */
export default function PayYearPage() {
  if (!isPayWeekEnabled()) notFound()
  return (
    <PageShell width="detail">
      <Link href="/admin/payroll" className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline">Pay this week</Link>
      <PayYearClient />
    </PageShell>
  )
}
