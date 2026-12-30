export const dynamic = 'force-dynamic'

import { requireAuth } from '@/lib/auth'
import { redirect } from 'next/navigation'
import SubJobsClient from './SubJobsClient'
import { loadSubForUser, loadSubJobs } from '@/lib/sub-portal'
import { createServiceClient } from '@/lib/supabase/service'

/** The sub's open jobs. Reads only through lib/sub-portal.ts (service client, the sub's own company, finished jobs left out). */
export default async function SubJobsPage() {
  const { profile } = await requireAuth()
  const admin = createServiceClient()
  const sub = await loadSubForUser(admin, profile)
  if (!sub) redirect('/dashboard')
  let failed = false
  const jobs = await loadSubJobs(admin, sub).catch((e) => {
    console.error('[subs] jobs failed', e)
    failed = true
    return []
  })
  return <SubJobsClient jobs={jobs} failed={failed} companyName={sub.companyName || 'Sub Portal'} />
}
