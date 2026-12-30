import Link from 'next/link'
import { redirect } from 'next/navigation'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { getOrgFeatures, requireOrgFeaturePage } from '@/lib/org-features-server'
import { isRegionalBonusApproverRole } from '@/lib/payroll-admin-access'
import { payrollAdminAllowed } from '@/lib/payroll-admin-api'
import { bonusShowFromParam } from '@/lib/bonus-tiles'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { createServiceClient } from '@/lib/supabase/service'
import { tickerWindows } from '@/lib/ticker-windows'
import BonusApprovalClient from './BonusApprovalClient'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/**
 * Money → Bonuses: approve every payroll_bonus_lines row (setter ramp, manual, later crew bonuses).
 * Lives outside app/admin/payroll on purpose: that layout admits payroll admins only, and regional bonus approvers
 * (their reporting tree, enforced by the API) must keep today's access without gaining any other payroll page.
 * Deliberately NOT under app/admin/sisu either: it is pay, so it works with Sisu / incentives switched off.
 */
export default async function BonusesPage({ searchParams }: { searchParams?: { show?: string } }) {
  const { profile } = await requireAuth()
  // A payroll admin whose money OFF switch is on is redirected (not shown a page whose APIs refuse them).
  const isPayrollAdmin = await payrollAdminAllowed(profile)
  const canAccess = isPayrollAdmin || isRegionalBonusApproverRole(profile.role)
  if (!canAccess) redirect('/dashboard')
  await requireOrgFeaturePage(profile.org_id, 'payroll')

  // The company's own switches decide which bonus programs the intro names (lib/bonus-programs.ts).
  const features = await getOrgFeatures(profile.org_id)
  // The company's week for the ticker (never the phone's clock).
  const windows = tickerWindows(await loadOrgTimeZone(createServiceClient(), profile.org_id))

  return (
    <PageShell width="detail">
      {isPayrollAdmin && (
        <Link href="/admin/payroll" className="inline-flex min-h-tap items-center self-start text-ui-sm font-semibold text-brand-800 hover:text-brand-900">
          ← Payroll
        </Link>
      )}
      <BonusApprovalClient key={searchParams?.show ?? ''} isFullAdmin={isPayrollAdmin} features={features} windows={windows} show={bonusShowFromParam(searchParams?.show)} />
    </PageShell>
  )
}
