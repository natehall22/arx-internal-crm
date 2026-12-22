import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { signCrewDrawing } from '@/lib/files/drawings'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * GET /api/subs/jobs/[id]/drawings/[documentId] — a signed-in trade partner opens ONE current drawing / permit set of a job
 * assigned to its own sub company, in its own company (lib/files/drawings.ts). Answers a 10-minute signed link (redirect).
 * Anyone else, another job, an older version or a finished job answers 404.
 */
export async function GET(_request: Request, { params }: { params: { id: string; documentId: string } }) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const { data: subId } = await admin.rpc('get_sub_id_for_user', { user_uuid: profile.id })
  if (!subId) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: job } = await admin
    .from('production_jobs')
    .select('id')
    .eq('id', params.id)
    .eq('org_id', profile.org_id)
    .eq('assigned_sub_id', subId as string)
    .maybeSingle()
  if (!job) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const url = await signCrewDrawing(admin, profile.org_id, params.id, params.documentId)
  if (!url) return NextResponse.json({ error: 'This drawing isn’t available any more. Ask the office for the latest.' }, { status: 404 })
  return NextResponse.redirect(url)
}
