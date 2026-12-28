import type { Metadata } from 'next'
import { buildJobRunSheet, toCrewRunSheet } from '@/lib/job-run-sheet'
import { loadOrgLookStyle } from '@/lib/company-look-server'
import { cache } from 'react'

import { createServiceClient } from '@/lib/supabase/service'
import { CREW_WORK_FINISHED_MESSAGE, crewLinkPhotoCounts, resolveCrewLink } from '@/lib/crew-link'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { getDocumentBrand } from '@/lib/org-brand'
import { loadJobPhotoRule } from '@/lib/job-photos-db'
import { loadCrewNotes } from '@/lib/threads/crew-notes'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { lotLabel } from '@/lib/properties'
import { orgDb } from '@/lib/supabase/org-db'
import CrewPhotoCapture from './CrewPhotoCapture'

export const dynamic = 'force-dynamic'

/** One link + company lookup per request, shared by the page and its <title>. Company-level page → company identity. */
const loadCrewLink = cache(async (token: string) => {
  const admin = createServiceClient()
  const link = await resolveCrewLink(admin, token)
  const brand = await getDocumentBrand(admin, link.ok ? link.ctx.orgId : link.orgId)
  return { admin, link, brand }
})

export async function generateMetadata({ params }: { params: { token: string } }): Promise<Metadata> {
  const { brand } = await loadCrewLink(params.token)
  return {
    title: `Job photos — ${brand.casualName}`,
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  }
}

/**
 * Public crew photo page, opened from the link in a trade's calendar invite.
 * The token authorizes exactly one trade — see `lib/crew-link.ts`.
 */
export default async function CrewPhotoPage({ params }: { params: { token: string } }) {
  const { admin, link, brand } = await loadCrewLink(params.token)

  if (!link.ok && link.reason === 'finished') {
    // Finished work (lib/crew-link.ts crewAccessClosed): no address, no job number, no details.
    return (
      <main className="min-h-screen bg-[#f7f6f2] px-4 py-10">
        <div className="mx-auto max-w-md rounded-xl border border-[#e5e3dc] bg-white p-6 text-center" data-testid="crew-link-finished">
          <h1 className="text-xl font-bold text-[#2c2c2a]">{CREW_WORK_FINISHED_MESSAGE}</h1>
        </div>
      </main>
    )
  }

  if (!link.ok) {
    return (
      <main className="min-h-screen bg-[#f7f6f2] px-4 py-10">
        <div className="mx-auto max-w-md rounded-xl border border-[#e5e3dc] bg-white p-6 text-center">
          <h1 className="text-xl font-bold text-[#2c2c2a]">
            {link.reason === 'expired' ? 'This photo link has expired' : 'This photo link isn’t active'}
          </h1>
          <p className="mt-2 text-base text-[#2c2c2a]">{`Call ${brand.shortName} for a new link.`}</p>
        </div>
      </main>
    )
  }

  const counts = await crewLinkPhotoCounts(admin, link.ctx)
  const notes = await loadCrewNotes(admin, link.ctx).catch(() => [])
  const orgTrades = await loadOrgTrades(admin, link.ctx.orgId)
  const dailyLog = await isOrgFeatureOn(link.ctx.orgId, 'projectTools')

  // Insurance job: the crew's final photos go in the claim's depreciation package, so they upload as the original file.
  // A failed read keeps the original (evidence wins over upload size).
  let keepOriginal = false
  try {
    const { data: src, error } = await orgDb(admin, link.ctx.orgId).from('production_jobs').select('job_source').eq('id', link.ctx.jobId).maybeSingle()
    keepOriginal = error ? true : (src as { job_source?: string | null } | null)?.job_source === 'insurance'
  } catch {
    keepOriginal = true
  }

  // Property tools: "Lot 14 · Oak Ridge" when the job is on a builder's lot. A failed read just leaves it out.
  let lot: string | null = null
  if (dailyLog) {
    try {
      const db = orgDb(admin, link.ctx.orgId)
      const { data: job } = await db.from('production_jobs').select('property_id').eq('id', link.ctx.jobId).maybeSingle()
      const propertyId = (job as { property_id?: string | null } | null)?.property_id
      if (propertyId) lot = lotLabel((await db.from('properties').select('community, lot').eq('id', propertyId).maybeSingle()).data as { community: string | null; lot: string | null } | null)
    } catch (e) {
      console.error('[crew-link] lot label failed', e)
    }
  }

  const lookVars = await loadOrgLookStyle(admin, link.ctx.orgId)
  // The office's run sheet for THIS link's job only (job and company come from the resolved link, never the request).
  const runSheet = await buildJobRunSheet(admin, link.ctx.orgId, link.ctx.jobId).then((x) => (x ? toCrewRunSheet(x) : null)).catch(() => null)
  return (
    <CrewPhotoCapture
      runSheet={runSheet}
      lookVars={Object.keys(lookVars).length > 0 ? lookVars : null}
      lot={lot}
      token={params.token}
      tradeLabel={tradeLabel(link.ctx.trade, orgTrades)}
      addressText={link.ctx.addressText}
      jobNumber={link.ctx.jobNumber}
      initialCounts={counts}
      photosRequired={(await loadJobPhotoRule(admin, link.ctx.orgId, [link.ctx.jobId]))(link.ctx.trade, link.ctx.jobId)}
      brand={{ casualName: brand.casualName, shortName: brand.shortName }}
      crewNotes={notes}
      dailyLog={dailyLog}
      keepOriginal={keepOriginal}
    />
  )
}
