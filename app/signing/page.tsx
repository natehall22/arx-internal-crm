export const dynamic = 'force-dynamic'

import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import SigningList from '@/components/signing/SigningList'
import { PageHeader } from '@/components/ui/page-header'
import { requireAuth } from '@/lib/auth'
import { signingReadScope } from '@/lib/signing/access'
import { signingShowFromParam } from '@/lib/signing-tiles'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Everything out for signature, and the saved forms. NOT in the menu (Nathan, 2026-12-16: not every employee sees it): Today's
 * "Waiting for a signature" queue opens a row here (?open=), and Settings -> Forms opens the saved forms (#templates). Same who as
 * the old menu entry: not barred from sales documents (field roles), and `contracts:view` / `contracts:send`.
 */
export default async function SigningPage({ searchParams }: { searchParams?: { show?: string; open?: string } }) {
  const { profile } = await requireAuth()
  const admin = createServiceClient()
  if (!(await signingReadScope(admin, profile))) redirect('/today')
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
