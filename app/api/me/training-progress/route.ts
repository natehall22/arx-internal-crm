/**
 * GET/PUT /api/me/training-progress — the signed-in person's own new-rep training progress (days done, checklist ticks,
 * quizzes passed). Read and written by the rep-training site server-side with the rep's own Bearer token (or a cookie).
 * No ids in the URL or body: the row is always the caller's own, in the caller's own company. No money, no bonuses.
 * PUT is compare-and-write: the body carries `baseUpdatedAt` (the updatedAt it last saw, null if none); a mismatch is
 * 409 {error:'stale', updatedAt} and nothing is written.
 * Before migration 202612120010 is applied: GET answers empty defaults (logged), PUT answers 503.
 */
import { NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { COMPANY_LOOKUP_UNAVAILABLE } from '@/lib/company-host'
import { createServiceClient } from '@/lib/supabase/service'
import type { User } from '@/lib/types/database'
import { TRAINING_PROGRESS_MAX_BYTES, validateTrainingProgress } from '@/lib/training-progress'
import { loadOwnTrainingProgress, saveOwnTrainingProgress } from '@/lib/training-progress-db'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

async function authOrResponse(): Promise<{ profile: User } | { response: NextResponse }> {
  try {
    const { profile } = await requireAuthApi()
    return { profile }
  } catch (e) {
    if (e instanceof CompanyLookupUnavailableError) {
      return { response: NextResponse.json({ error: 'Temporarily unavailable', code: COMPANY_LOOKUP_UNAVAILABLE }, { status: 503, headers: NO_STORE }) }
    }
    return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE }) }
  }
}

export async function GET() {
  const auth = await authOrResponse()
  if ('response' in auth) return auth.response
  try {
    const progress = await loadOwnTrainingProgress(createServiceClient(), auth.profile.org_id, auth.profile.id)
    return NextResponse.json(progress, { headers: NO_STORE })
  } catch (e) {
    console.error('GET /api/me/training-progress', e)
    return NextResponse.json({ error: 'Could not load your training progress' }, { status: 500, headers: NO_STORE })
  }
}

export async function PUT(req: Request) {
  const auth = await authOrResponse()
  if ('response' in auth) return auth.response

  const declared = Number(req.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > TRAINING_PROGRESS_MAX_BYTES) {
    return NextResponse.json({ error: 'Too large' }, { status: 413, headers: NO_STORE })
  }
  let text: string
  try {
    text = await req.text()
  } catch {
    return NextResponse.json({ error: 'Could not read the request' }, { status: 400, headers: NO_STORE })
  }
  if (new TextEncoder().encode(text).length > TRAINING_PROGRESS_MAX_BYTES) {
    return NextResponse.json({ error: 'Too large' }, { status: 413, headers: NO_STORE })
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400, headers: NO_STORE })
  }
  const checked = validateTrainingProgress(body)
  if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400, headers: NO_STORE })

  try {
    const saved = await saveOwnTrainingProgress(createServiceClient(), auth.profile.org_id, auth.profile.id, checked.value, checked.baseUpdatedAt)
    if (!saved.ok && saved.reason === 'missing') {
      return NextResponse.json({ error: 'Training progress is not set up yet' }, { status: 503, headers: NO_STORE })
    }
    if (!saved.ok) {
      // Another device saved since this one last read: nothing written; the caller re-reads, merges and sends again.
      return NextResponse.json({ error: 'stale', updatedAt: saved.updatedAt }, { status: 409, headers: NO_STORE })
    }
    return NextResponse.json({ ok: true, updatedAt: saved.updatedAt }, { headers: NO_STORE })
  } catch (e) {
    console.error('PUT /api/me/training-progress', e)
    return NextResponse.json({ error: 'Could not save your training progress' }, { status: 500, headers: NO_STORE })
  }
}
