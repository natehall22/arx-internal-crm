import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { makeLotJobs, readMakeLotJobsInput } from '@/lib/lot-jobs-make'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST { customerId, development, propertyIds[], trades[] } — one job per picked lot with a crew per picked work type (the Developments
 * board's Make jobs sheet). Everything (permission, idempotency, audit) is in makeLotJobs; this route only reads the body.
 * Answers { made: [{ propertyId, lot, jobId }], skipped: [{ propertyId, lot, reason }], failed: [{ propertyId, lot, error }] }.
 */
export async function POST(req: NextRequest) {
  let authUser, profile
  try {
    ;({ authUser, profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const parsed = readMakeLotJobsInput(await req.json().catch(() => null))
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  const r = await makeLotJobs(createServiceClient(), profile.org_id, { userId: authUser.id, profile }, parsed.value)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ made: r.made, skipped: r.skipped, failed: r.failed })
}
