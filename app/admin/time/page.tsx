import { redirect } from 'next/navigation'

import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import TimeClockSettingsCard from '@/components/time/TimeClockSettingsCard'
import TimeWeekClient from '@/components/time/TimeWeekClient'
import { PageHeader } from '@/components/ui'
import { requireAuth } from '@/lib/auth'
import { getOrgFeatures, requireOrgFeaturePage } from '@/lib/org-features-server'
import { financialsSwitchedOff } from '@/lib/financials-access'
import { createServiceClient } from '@/lib/supabase/service'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { isSuperAdmin } from '@/lib/super-admin'
import { timeShowFromParam } from '@/lib/time-tiles'

export const dynamic = 'force-dynamic'

/** Time — the office's week of crew time (payroll admins). Fixes need a reason; an approved week is read-only. */
export default async function TimePage({ searchParams }: { searchParams?: { show?: string } }) {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'timeTracking')
  if (!isPayrollAdminRole(profile.role)) redirect('/today')
  // Paid totals and pay rates: an owner's money OFF switch hides them.
  if (await financialsSwitchedOff(createServiceClient(), profile)) redirect('/today')
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-4 sm:px-6">
        <SettingsBackLink />
        <PageHeader title="Time" subtitle="Crew time for the pay week. Hours go to payroll and labor cost to each job and visit on their own." />
        <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}><TimeWeekClient key={searchParams?.show ?? ''} show={timeShowFromParam(searchParams?.show)} /></MotionMemoryProvider>
        {isSuperAdmin(profile) ? <TimeClockSettingsCard canvassing={(await getOrgFeatures(profile.org_id)).canvassing} /> : null}
      </main>
    </div>
  )
}
