import { type Metadata } from 'next'
import { redirect } from 'next/navigation'

import TwoStepPanel from '@/components/two-step/TwoStepPanel'
import { PageHeader } from '@/components/ui'
import { requireAuthForTwoStep } from '@/lib/auth'
import { safeNextPath } from '@/lib/safe-next-path'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

export const metadata: Metadata = { title: 'Two-step sign-in' }

/**
 * Where requireAuth sends someone who must enter their authenticator code or set up an app (lib/mfa.ts). Reachable before two-step
 * is passed; nothing else is. Never in a support session (SUPPORT_NEVER_PATHS). Also the "Not now" stop for a person in the grace window.
 */
export default async function TwoStepPage({ searchParams }: { searchParams?: { next?: string } }) {
  const next = safeNextPath(searchParams?.next, '/today')
  const a = await requireAuthForTwoStep()
  if (!a) redirect(`/login?next=${encodeURIComponent(next)}`)
  if (a.context.support) redirect('/today')
  return (
    <div data-light-only className="min-h-screen bg-[#f6f5f2] text-[#1A1917]">
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-4 py-8">
        <PageHeader title="Two-step sign-in" subtitle={`Signed in as ${a.context.profile.email || a.context.authUser.email || ''}`} />
        <TwoStepPanel mode="gate" next={next} />
        <a href="/api/auth/logout" className="min-h-[44px] py-2 text-[16px] font-semibold text-[#1A1917] underline">
          Sign out
        </a>
      </main>
    </div>
  )
}
