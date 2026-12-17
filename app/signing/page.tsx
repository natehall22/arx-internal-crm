export const dynamic = 'force-dynamic'

import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import SigningList from '@/components/signing/SigningList'
import { PageHeader } from '@/components/ui/page-header'
import { requireAuth } from '@/lib/auth'
import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { signingShowFromParam } from '@/lib/signing-tiles'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Everything out for signature, and the saved forms. NOT in the menu (Nathan, 2026-12-16: not every employee sees it): Today's
 * "Waiting for a signature" queue opens a row here (?open=), and Settings -> Forms opens the saved forms (#templates). Same who as
 * the old menu entry: not barred from sales documents (field roles), and `contracts:view` / `contracts:send` (or a template manager).
 */
export default async function SigningPage({ searchParams }: { searchParams?: { show?: string; open?: string } }) {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  if (await resolveSalesDocAccessBarred(admin, authUser.id, profile)) redirect('/today')
  const perms = await resolveEffectivePermissionNames(admin, authUser.id, profile)
  if (!['contracts:view', 'contracts:send', 'teams:manage'].some((p) => effectiveHasPermission(perms, p))) redirect('/today')
  return (
    <>
      <Nav />
      <main className="px-3 py-4">
        <PageHeader title="Forms" />
        <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}><SigningList key={`${searchParams?.show ?? ''}|${searchParams?.open ?? ''}`} show={signingShowFromParam(searchParams?.show)} openId={/^[0-9a-f-]{36}$/i.test(searchParams?.open ?? '') ? searchParams?.open ?? null : null} /></MotionMemoryProvider>
      </main>
    </>
  )
}
