import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { answerSuggestion, GOPHER_REASON_MAX } from '@/lib/gopher/suggestions'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** POST { answer: 'not_now' | 'not_useful', reason? } — the person's answer to one of their OWN Gopher suggestions. Changes nothing else. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  let profile: Awaited<ReturnType<typeof requireAuthApi>>['profile']
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const body = (await request.json().catch(() => null)) as { answer?: unknown; reason?: unknown } | null
  const answer = body?.answer
  if (answer !== 'not_now' && answer !== 'not_useful') return NextResponse.json({ error: 'Pick Not now or Not useful' }, { status: 400 })
  const reason = typeof body?.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim().slice(0, GOPHER_REASON_MAX) || null : null
  try {
    if (!(await answerSuggestion(createServiceClient(), profile, params.id, answer, reason))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[gopher] answer not saved', e)
    return NextResponse.json({ error: 'Could not save. Try again.' }, { status: 500 })
  }
}
