export const dynamic = 'force-dynamic'

import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import SigningList from '@/components/signing/SigningList'
import { PageHeader } from '@/components/ui/page-header'
import { requireAuth } from '@/lib/auth'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { signingShowFromParam } from '@/lib/signing-tiles'
import { createServiceClient } from '@/lib/supabase/service'

/** Everything out for signature, and the saved forms. */
export default async function SigningPage({ searchParams }: { searchParams?: { show?: string } }) {
  const { authUser, profile } = await requireAuth()
  if (await resolveSalesDocAccessBarred(createServiceClient(), authUser.id, profile)) redirect('/today')
  return (
    <>
      <Nav />
      <main className="px-3 py-4">
        <PageHeader title="Forms" />
        <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}><SigningList key={searchParams?.show ?? ''} show={signingShowFromParam(searchParams?.show)} /></MotionMemoryProvider>
      </main>
    </>
  )
}
