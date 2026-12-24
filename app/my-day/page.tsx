export const dynamic = 'force-dynamic'

import type { Metadata } from 'next'
import Link from 'next/link'

import Nav from '@/components/Nav'
import CrewPicker from '@/components/crew/CrewPicker'
import { EmptyState } from '@/components/ui/empty-state'
import { requireAuth } from '@/lib/auth'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { MY_DAY_TOKEN_PREFIX } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'
import { loadCrewSubIds } from '@/lib/time-tracking-db'
import CrewDayPage from '@/app/crew/day/[token]/page'

export const metadata: Metadata = { title: 'My day', robots: { index: false, follow: false } }

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto max-w-md px-4 py-6">{children}</main>
    </div>
  )
}

/**
 * "My day" for a signed-in crew lead: their crew's day, the same page a texted crew link opens (/crew/day/[token]), with
 * no link. The crew page is handed `me.<crew id>`; lib/service-plans-db.ts resolveCrewDay accepts it only for this
 * session's own lead of that crew (and every /api/crew/day call from the page re-checks it). Several crews → a picker.
 */
export default async function MyDayPage({ searchParams }: { searchParams?: { crew?: string } }) {
  const { profile } = await requireAuth({ next: '/my-day' })
  const admin = createServiceClient()
  if (!(await isOrgFeatureOn(profile.org_id, 'servicePlans'))) {
    return (
      <Shell>
        <EmptyState title="My day isn’t set up" body="Your company doesn’t use crew days yet." action={<Link href="/today" className="font-semibold text-ink underline">Go to Today</Link>} />
      </Shell>
    )
  }
  let led: string[] = []
  let failed = false
  try {
    led = (await loadCrewSubIds(admin, profile.org_id, profile.id)).led
  } catch (e) {
    console.error('[my-day] crews failed', e)
    failed = true
  }
  if (failed || led.length === 0) {
    return (
      <Shell>
        <EmptyState
          title={failed ? 'Couldn’t load your crew' : 'You’re not set as a crew lead'}
          body={failed ? 'Try again in a minute.' : 'Ask the office to make you the lead of your crew, then open My day again.'}
        />
      </Shell>
    )
  }
  const picked = searchParams?.crew && led.includes(searchParams.crew) ? searchParams.crew : led.length === 1 ? led[0] : null
  if (!picked) {
    const { data } = await orgDb(admin, profile.org_id).from('sub_contractors').select('id, company_name').in('id', led)
    const names = new Map(((data ?? []) as Array<{ id: string; company_name: string | null }>).map((s) => [s.id, s.company_name ?? 'Crew']))
    return (
      <Shell>
        <CrewPicker
          crews={led
            .map((id) => ({ id, name: names.get(id) ?? 'Crew' }))
            .sort((a, b) => a.name.localeCompare(b.name))}
        />
      </Shell>
    )
  }
  return (
    <>
      <Nav />
      {await CrewDayPage({ params: { token: `${MY_DAY_TOKEN_PREFIX}${picked}` } })}
    </>
  )
}
