import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { decideBatch, personContext } from '@/lib/ai-connector/changes-review'
import { MAX_BATCH_CHANGES } from '@/lib/ai-connector/config'
import { ToolError } from '@/lib/ai-connector/tools/types'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
/** Up to 40 changes, one after another. */
export const maxDuration = 60

/**
 * POST { ids: string[], decision: 'approve' | 'decline' } — the signed-in PERSON approves or declines several of their own AI
 * changes at once. Same door as the single page (session cookie + same-site browser Origin; an AI key reaches nothing), and
 * each change still goes through the one engine with its own checks and audit row. Tools on the batch list only
 * (lib/ai-connector/change-risk.ts); the rest are answered `one_at_a_time`.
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
  if (ids.length > MAX_BATCH_CHANGES) return NextResponse.json({ error: `Pick at most ${MAX_BATCH_CHANGES} at a time.` }, { status: 400 })
  const ctx = await personContext({ admin: createServiceClient(), profile, userId: profile.id, orgId: profile.org_id })
  try {
    const results = await decideBatch(ctx, ids, body.decision)
    return NextResponse.json({ ok: true, results })
  } catch (e) {
    // Refused as a whole, before anything was saved (too many approvals this minute).
    if (e instanceof ToolError) return NextResponse.json({ error: `${e.message} Nothing was saved.` }, { status: 429 })
    console.error('[ai-changes] batch failed', e)
    return NextResponse.json({ error: 'Something went wrong. Reload to see what was saved, then try the rest again.' }, { status: 500 })
  }
}
