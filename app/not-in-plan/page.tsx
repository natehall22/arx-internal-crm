import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { isOrgFeature, ORG_FEATURE_DEFS, PLAN_UNREAD_MESSAGE, planIncludes } from '@/lib/org-features'
import { getOrgFeatureState } from '@/lib/org-features-server'
import { isOwnerProfile } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'
import { orgDb } from '@/lib/supabase/org-db'

export const dynamic = 'force-dynamic'

/** Where a direct link to a part of the app the company's plan does not include lands (requireOrgFeaturePage). Says what, and who to ask. */
export default async function NotInPlanPage({ searchParams }: { searchParams?: { part?: string | string[] } }) {
  const { profile } = await requireAuth()
  const part = searchParams?.part
  if (!isOrgFeature(part)) redirect('/today')
  const { features, entitled } = await getOrgFeatureState(profile.org_id)
  // Back in the plan since the link was made (or only switched off by the company): nothing to say here.
  if (features[part] || (entitled && planIncludes(entitled, part))) redirect('/today')
  if (!entitled) {
    return (
      <PageShell width="form">
        <PageHeader title="Try again" />
        <Card className="p-4 sm:p-6"><p className="text-ui-base text-ink">{PLAN_UNREAD_MESSAGE}</p></Card>
      </PageShell>
    )
  }
  const owner = isOwnerProfile(profile)
  let ask = 'your company’s owner'
  if (!owner) {
    const { data } = await orgDb(createServiceClient(), profile.org_id).from('users').select('full_name').eq('is_super_admin', true).eq('active', true).order('full_name').limit(3)
    const names = ((data ?? []) as Array<{ full_name: string | null }>).map((u) => u.full_name?.trim()).filter((n): n is string => !!n)
    if (names.length) ask = names.join(' or ')
  }
  return (
    <PageShell width="form">
      <PageHeader title="Not in your plan" />
      <Card className="p-4 sm:p-6">
        <p className="text-ui-base text-ink"><span className="font-semibold">{ORG_FEATURE_DEFS[part].label}</span> isn’t part of your company’s plan.</p>
        <p className="mt-2 text-ui-base text-ink">{owner ? 'To add it, contact support.' : `To use it, ask ${ask}.`} Anything already saved is kept.</p>
        <Button asChild className="mt-4"><Link href="/today">Back to Today</Link></Button>
      </Card>
    </PageShell>
  )
}
