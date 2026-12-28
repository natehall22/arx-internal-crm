import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { getOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import CompPlansClient from './CompPlansClient'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

export default async function CompPlansPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'payroll')
  // The original company's published ladder and its programs are its own material: any other company gets plain words.
  const original = usesOriginalCompanyAssets(await getOrgBrand(createServiceClient(), profile.org_id))
  return <CompPlansClient original={original} />
}
