export const dynamic = 'force-dynamic'

import { jobHiddenFrom } from '@/lib/category-scope'
import { notFound, redirect } from 'next/navigation'

import { requireAuth } from '@/lib/auth'
import { buildJobRunSheet, toClientRunSheet } from '@/lib/job-run-sheet'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'

import JobSheetsEditor from './JobSheetsEditor'

export default async function JobSheetsPage({ params }: { params: { id: string } }) {
  const { authUser, profile } = await requireAuth({ next: `/ops/jobs/${encodeURIComponent(params.id)}/sheets` })
  const admin = createServiceClient()

  const { canJobBoard, canEditJobs } = await resolveOpsAccess(admin, authUser.id, profile)
  if (!canJobBoard) redirect('/dashboard')

  if (await jobHiddenFrom(admin, profile, params.id)) notFound()
  const sheet = await buildJobRunSheet(admin, profile.org_id, params.id)
  if (!sheet) notFound()

  return (
    <JobSheetsEditor
      initialSheet={toClientRunSheet(sheet)}
      canEdit={canEditJobs}
      scope={sheet.soldScope}
      coverage={sheet.coverage}
      // Same value as the job page's order list and documents links.
      showOrder={sheet.roofWork}
    />
  )
}
