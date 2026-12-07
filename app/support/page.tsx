import { notFound } from 'next/navigation'

import { isPlatformFence } from '@/lib/company-host'
import { getRequestHostFence } from '@/lib/company-host-server'
import { createServiceClient } from '@/lib/supabase/service'
import { listSupportCompanies } from '@/lib/support/access'
import { listPlanCompanies } from '@/lib/support/plans'
import { getPlatformStaffContext, platformOrgProblems } from '@/lib/support/staff'
import PlatformSignOut from '@/components/support/PlatformSignOut'

import SupportCompanies from './SupportCompanies'
import SupportPlans from './SupportPlans'

export const dynamic = 'force-dynamic'

/** Platform support staff only (server-side check against platform_support_staff). Anyone else gets a plain 404. */
export default async function SupportPage() {
  const ctx = await getPlatformStaffContext()
  if (!ctx) notFound()
  const admin = createServiceClient()
  const onPlatform = isPlatformFence(await getRequestHostFence())
  if (onPlatform) await platformOrgProblems(admin) // logs loudly when PLATFORM_ORG_ID is not a clean platform org
  const companies = await listSupportCompanies(admin)
  // Plans are the platform's own job: listed for every company, no support grant needed (lib/support/plans.ts).
  const plans = await listPlanCompanies(admin).catch((e) => {
    console.error('[support] plans not readable', e)
    return []
  })
  return (
    <div className="min-h-screen bg-surface-subtle">
      <main className="mx-auto max-w-3xl px-4 py-6">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[22px] font-semibold text-[#2c2c2a]">Support</h1>
          {onPlatform ? <PlatformSignOut /> : null}
        </div>
        <p className="mb-4 text-[16px] text-[#2c2c2a]">Companies that allow support access. You start in view-only mode; every visit is logged and shown to the company.</p>
        <SupportCompanies companies={companies.map((c) => ({ orgId: c.orgId, name: c.name, always: c.access.kind === 'always', expiresAt: c.access.kind === 'grant' ? c.access.expiresAt : null, users: c.users }))} />
        <SupportPlans companies={plans} />
      </main>
    </div>
  )
}
