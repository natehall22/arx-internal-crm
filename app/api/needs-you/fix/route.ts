/**
 * GET /api/needs-you/fix?job=<id> — what is still wrong on this job for the caller (lib/needs-fix-server.ts). Read-only: the
 * "Fix it" highlight asks on arrival and again after each save. 403 = not theirs to see.
 */
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadJobFixState } from '@/lib/needs-fix-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(req: NextRequest) {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const job = req.nextUrl.searchParams.get('job') ?? ''
  if (!UUID.test(job)) return NextResponse.json({ error: 'Which job?' }, { status: 400 })
  try {
    const state = await loadJobFixState(createServiceClient(), ctx.authUser.id, ctx.profile as never, job)
    if (!state) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return NextResponse.json(state)
  } catch (e) {
    console.error('GET /api/needs-you/fix', e)
    return NextResponse.json({ error: 'Could not check' }, { status: 500 })
  }
}
