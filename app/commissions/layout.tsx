import type { ReactNode } from 'react'

import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'

/** Pay statements are part of payroll: the pages under here load themselves in the browser, so the feature is checked here. */
export default async function CommissionsLayout({ children }: { children: ReactNode }) {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'payroll')
  return <>{children}</>
}
