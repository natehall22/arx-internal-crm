import { NextResponse } from 'next/server'

import { recordAiFeedback } from '@/lib/ai/feedback'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST { runId, rating?: 'up'|'down', reason?, outcome?: 'used'|'used_edited'|'not_used' } — the person's judgment of one
 * in-app AI draft (`runId` = the `aiRunId` the AI route returned). Only the person who got the draft, in their own
 * company. Idempotent: one row per person per draft (lib/ai/feedback.ts). 503 `not_ready` until migration 202612220160.
 */
export async function POST(request: Request) {
  let who: { orgId: string; userId: string }
  try {
    const { authUser, profile } = await requireAuthApi()
    who = { orgId: profile.org_id, userId: authUser.id }
  } catch (error) {
    if (error instanceof Error && error.message === 'Account disabled') return NextResponse.json({ error: 'Account disabled' }, { status: 403 })
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const r = await recordAiFeedback(createServiceClient(), who, { runId: body.runId, rating: body.rating, reason: body.reason, outcome: body.outcome })
  if (!r.ok) return NextResponse.json({ error: r.error, ...(r.code ? { code: r.code } : {}) }, { status: r.status })
  return NextResponse.json({ ok: true })
}
