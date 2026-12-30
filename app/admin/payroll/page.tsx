export const dynamic = 'force-dynamic'

import { Suspense } from 'react'

import SettingsBackLink from '@/components/admin/SettingsBackLink'
import PayWeekClient from '@/components/payroll/PayWeekClient'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { getOrgFeatures } from '@/lib/org-features-server'
import { isPayWeekEnabled } from '@/lib/payroll-flag'

import LegacyPayrollPage from './LegacyPayrollPage'

/** Payroll: one screen — "Pay this week". (The access gate is app/admin/payroll/layout.tsx.) */
export default async function PayrollPage() {
  // PAYROLL_PAY_WEEK_ENABLED off (the ship default): the payroll hub exactly as it was before this release.
  if (!isPayWeekEnabled()) {
    const { profile } = await requireAuth()
    return <LegacyPayrollPage features={await getOrgFeatures(profile.org_id)} />
  }
  const { profile } = await requireAuth()
  return (
    <PageShell width="detail">
      <SettingsBackLink />
      <Suspense fallback={null}>
        <PayWeekClient />
      </Suspense>
    </PageShell>
  )
}
