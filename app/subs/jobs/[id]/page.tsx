export const dynamic = 'force-dynamic'

import { createServiceClient } from '@/lib/supabase/service'
import { loadCurrentCrewDrawings, type CrewDrawing } from '@/lib/files/drawings'
import { buildJobRunSheet, toCrewRunSheet, type CrewRunSheet } from '@/lib/job-run-sheet'
import { requireAuth } from '@/lib/auth'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import SubJobDetailClient from './SubJobDetailClient'
import { CREW_WORK_FINISHED_MESSAGE } from '@/lib/crew-link'
import { loadSubForUser, loadSubJobDetail } from '@/lib/sub-portal'

interface PageProps {
  params: { id: string }
}

/** One of the sub's jobs. Reads only through lib/sub-portal.ts (service client, the sub's own company, assigned to this sub). */
export default async function SubJobDetailPage({ params }: PageProps) {
  const { profile } = await requireAuth()
  const admin = createServiceClient()
  const sub = await loadSubForUser(admin, profile)
  if (!sub) redirect('/dashboard')

  const r = await loadSubJobDetail(admin, sub, params.id)
  if (r.kind === 'not_found') notFound()
  // A finished job is closed to the sub (2026-12-22, Nathan; lib/crew-link.ts crewAccessClosed, after the company's grace hours):
  // nothing of the job was read past the status.
  if (r.kind === 'finished') {
    return (
      <main className="min-h-screen bg-[#f7f6f2] px-4 py-10">
        <div className="mx-auto max-w-md rounded-xl border border-[#e5e3dc] bg-white p-6 text-center" data-testid="sub-job-finished"> {/* ui-ok: same plain finished card as /crew/<token> */}
          <h1 className="text-xl font-bold text-[#2c2c2a]">{CREW_WORK_FINISHED_MESSAGE}</h1> {/* ui-ok: the same plain finished card as the crew link page (/crew/<token>) */}
          <Link href="/subs/jobs" className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#2c2c2a] px-4 text-base font-semibold text-white">Back to my jobs</Link> {/* ui-ok: same plain finished card as /crew/<token> */}
        </div>
      </main>
    )
  }

  // The office's run sheet (notes + scope counts, no prices): built only AFTER the job is proven this sub's and open, for its own company.
  let runSheet: CrewRunSheet | null = null
  try {
    const sheet = await buildJobRunSheet(admin, sub.orgId, r.job.id)
    runSheet = sheet ? toCrewRunSheet(sheet) : null
  } catch (e) {
    console.error('[subs] run sheet failed', e)
  }
  // Drawings: the job's current Drawings and Permit set (titles + revision dates, never a price or a note), read only after the job is
  // proven this sub's and open, for its own company (the loader applies the same finished rule again). A failed read shows none.
  let drawings: CrewDrawing[] = []
  try {
    drawings = (await loadCurrentCrewDrawings(admin, sub.orgId, [r.job.id]))[r.job.id] ?? []
  } catch (e) {
    console.error('[subs] drawings failed', e)
  }
  const { org_id: _org, ...job } = r.job
  void _org
  return <SubJobDetailClient job={job} runSheet={runSheet} drawings={drawings} companyName={sub.companyName || 'Sub Portal'} />
}
