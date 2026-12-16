import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import { requireAuth } from '@/lib/auth'
import { isSisuAdminRole } from '@/lib/sisu-admin-access'
import { isOrgFeatureOn } from '@/lib/org-features-server'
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
  const incentivesOn = await isOrgFeatureOn(profile.org_id, 'incentives')

  return (
    // Light page (2026-12-16, Sisu Phase 2). The older Sisu screens (accountability, setter ramp) still draw their own
    // dark panel inside it until they are converted.
    <div className="min-h-screen bg-surface-subtle text-ink">
      <Nav />
      <div className="mx-auto max-w-7xl px-4 py-8">
        <SettingsBackLink className="mb-3" />

        <div className="mb-6">
          <h1 className="text-3xl font-black tracking-tight text-ink">Sisu program</h1>
          <p className="mt-2 max-w-2xl text-sm text-ink-muted">
            Heats, contests, badges, setter ramp, and field marketer accountability.
          </p>
        </div>

        <Suspense fallback={<Card className="h-11" />}>
          <SisuHubNav showIncentives={incentivesOn} />
        </Suspense>

        <div className="mt-6">{children}</div>
      </div>
    </div>
  )
}
