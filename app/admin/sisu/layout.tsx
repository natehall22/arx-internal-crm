import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import { requireAuth } from '@/lib/auth'
import { loadRequestSisuCss } from '@/lib/company-look-server'
import { isSisuAdminRole } from '@/lib/sisu-admin-access'
import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { getOrgFeatures } from '@/lib/org-features-server'
import SisuHubNav from './SisuHubNav'
import { Card } from '@/components/ui/card'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export default async function SisuAdminLayout({ children }: { children: ReactNode }) {
  const { profile } = await requireAuth()

  if (!isSisuAdminRole(profile.role)) {
    redirect('/dashboard')
  }

  // Incentives switched off (Settings → Features): only the pay tool stays (Setter Ramp). Bonus approval is not part
  // of this hub any more: it is Money → Bonuses (app/admin/bonuses), independent of this layout.
  const { incentives: incentivesOn, payroll: payrollOn } = await getOrgFeatures(profile.org_id)

  return (
    // Light page (2026-12-16, Sisu Phase 2).
    <div className="min-h-screen bg-surface-subtle text-ink">
      <style>{await loadRequestSisuCss()}</style>
      <Nav />
      <div className="mx-auto max-w-7xl px-4 py-8 max-sm:py-3">
        <SettingsBackLink className="mb-3" />

        <div className="mb-6 max-sm:mb-3">
          <h1 className="look-h1 text-ui-title text-ink">Sisu program</h1>
          <p className="mt-2 max-w-2xl text-sm text-ink-muted max-sm:hidden">
            Heats, prizes to hand out, contests, points, badges, setter ramp, and field marketer accountability.
          </p>
        </div>

        <Suspense fallback={<Card className="h-11" />}>
          <SisuHubNav showIncentives={incentivesOn} showPay={payrollOn} showPoints={isContestAdmin(profile)} />
        </Suspense>

        <div className="mt-6 max-sm:mt-3">{children}</div>
      </div>
    </div>
  )
}
