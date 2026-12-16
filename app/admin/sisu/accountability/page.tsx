import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'

import AccountabilityClient from './AccountabilityClient'

export default async function AccountabilityPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  // Still a dark screen: drawn on its own dark panel inside the light Sisu page until it is converted.
  return (
    <div className="rounded-ui bg-slate-950 p-4 text-white">
      <AccountabilityClient />
    </div>
  )
}
