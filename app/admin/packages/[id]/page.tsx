export const dynamic = 'force-dynamic'

import { notFound, redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import PackageEditor from '@/components/service-plans/PackageEditor'
import { requireAuth } from '@/lib/auth'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { canManageTemplates } from '@/lib/service-plans-access-rules'
import { isSuperAdmin } from '@/lib/super-admin'

/** One membership package, full page (new = /admin/packages/new). Same gate as the server routes: admins and owners. */
export default async function PackagePage({ params }: { params: { id: string } }) {
  const { profile } = await requireAuth()
  if (!(await isOrgFeatureOn(profile.org_id, 'servicePlans'))) notFound()
  if (!canManageTemplates(true, profile.role, isSuperAdmin(profile))) redirect('/admin')
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto max-w-3xl px-4 py-4 pb-40 sm:px-6">
        <PackageEditor id={params.id === 'new' ? null : params.id} />
      </main>
    </div>
  )
}
