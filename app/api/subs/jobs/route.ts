import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadSubForUser, loadSubJobs } from '@/lib/sub-portal'
import { createServiceClient } from '@/lib/supabase/service'

/** GET — the signed-in sub's open jobs (lib/sub-portal.ts: the sub's own company, finished jobs left out). */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const sub = await loadSubForUser(admin, profile)
  if (!sub) return NextResponse.json({ error: 'Not a sub contractor' }, { status: 403 })
  try {
    return NextResponse.json({ jobs: await loadSubJobs(admin, sub) })
  } catch (error) {
    console.error('Error fetching sub jobs:', error)
    return NextResponse.json({ error: 'Failed to fetch jobs' }, { status: 500 })
  }
}
