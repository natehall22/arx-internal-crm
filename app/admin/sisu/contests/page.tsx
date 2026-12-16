import { redirect } from 'next/navigation'

import SisuReviewClient from '@/components/sisu/SisuReviewClient'
import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { isContestAdmin } from '@/lib/sisu-contest-rules'

export const dynamic = 'force-dynamic'

/** Owner / admin: contest prizes to hand out and wins with a later-cancelled sale (KR-97). Managers use /sisu/contests. */
export default async function SisuContestsAdminPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  if (!isContestAdmin(profile)) redirect('/sisu/contests')
  return <SisuReviewClient />
}
