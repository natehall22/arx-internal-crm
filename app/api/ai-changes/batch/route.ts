import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { decideBatch, MAX_BATCH, personContext } from '@/lib/ai-connector/changes-review'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST { ids: string[], decision: 'approve' | 'decline' } — the signed-in PERSON approves or declines several of their own AI
 * changes at once. Same door as the single page (session cookie + same-site browser Origin; an AI key reaches nothing), and
 * each change still goes through the one engine with its own checks and audit row. Low-risk changes only (the engine's
 * caller answers `one_at_a_time` for the rest).
 */
export async function POST(request: Request) {
  if (!request.headers.get('origin') || crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const body = (await request.json().catch(() => null)) as { ids?: unknown; decision?: unknown } | null
  if (body?.decision !== 'approve' && body?.decision !== 'decline') return NextResponse.json({ error: 'Choose Approve or Decline.' }, { status: 400 })
  const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string') : []
  if (ids.length === 0) return NextResponse.json({ error: 'Pick at least one change.' }, { status: 400 })
  if (ids.length > MAX_BATCH) return NextResponse.json({ error: `Pick at most ${MAX_BATCH} at a time.` }, { status: 400 })
  const ctx = await personContext({ admin: createServiceClient(), profile, userId: profile.id, orgId: profile.org_id })
  try {
    const results = await decideBatch(ctx, ids, body.decision)
    return NextResponse.json({ ok: true, results })
  } catch (e) {
    console.error('[ai-changes] batch failed', e)
    return NextResponse.json({ error: 'Something went wrong. Check the list and try again.' }, { status: 500 })
  }
}
