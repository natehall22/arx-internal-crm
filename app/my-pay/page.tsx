export const dynamic = 'force-dynamic'

import MyPayClient from '@/components/payroll/MyPayClient'
import { PageShell } from '@/components/ui/page-shell'
import { notFound } from 'next/navigation'

import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { isPayWeekEnabled } from '@/lib/payroll-flag'

/** My pay: what's on my next check, what's coming, what I was paid — each line with its math. Everyone sees only their own. */
export default async function MyPayPage() {
  if (!isPayWeekEnabled()) notFound() // ships OFF (PAYROLL_PAY_WEEK_ENABLED)
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'payroll')
  return (
    <PageShell width="detail" className="max-w-5xl">
      <MyPayClient />
    </PageShell>
  )
}
