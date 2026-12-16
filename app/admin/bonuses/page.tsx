import Link from 'next/link'
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { redirect } from 'next/navigation'
import Nav from '@/components/Nav'
import { requireAuth } from '@/lib/auth'
import { getOrgFeatures } from '@/lib/org-features-server'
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

  // The company's own switches decide which bonus programs the intro names (lib/bonus-programs.ts).
  const features = await getOrgFeatures(profile.org_id)
  // The company's week for the ticker (never the phone's clock).
  const windows = tickerWindows(await loadOrgTimeZone(createServiceClient(), profile.org_id))

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto max-w-3xl px-4 py-4 sm:px-6">
        {isPayrollAdmin && (
          <Link href="/admin/payroll" className="mb-3 inline-flex min-h-[44px] items-center text-sm font-medium text-brand-800 hover:text-brand-900">
            ← Payroll
          </Link>
        )}
        <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}><BonusApprovalClient key={searchParams?.show ?? ''} isFullAdmin={isPayrollAdmin} features={features} windows={windows} show={bonusShowFromParam(searchParams?.show)} /></MotionMemoryProvider>
      </main>
    </div>
  )
}
