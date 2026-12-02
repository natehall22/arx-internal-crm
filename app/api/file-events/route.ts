import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { isFileEvent } from '@/lib/customer-file/events'
import { consumePublicEstimateRateLimit } from '@/lib/public-estimate-rate-limit'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'

/** One Customer File usage event (lib/customer-file/events.ts): fixed kind + key only. Best effort: a missing table is not an error. */
export async function POST(request: Request) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  // A person opening sections cannot need more than a few a second: 120 a minute each (per server instance; a loose cap, not security).
  if (!consumePublicEstimateRateLimit({ key: `file-events:${profile.id}`, limit: 120, windowMs: 60_000 }).ok) return NextResponse.json({ error: 'Too many' }, { status: 429 })
  const body = await request.json().catch(() => ({}))
  if (!isFileEvent(body?.event, body?.key)) return NextResponse.json({ error: 'Bad event' }, { status: 400 })
  const { error } = await orgDb(createServiceClient(), profile.org_id).from('file_events').insert({ user_id: profile.id, event: body.event, key: body.key })
  return NextResponse.json({ ok: !error })
}
