import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { recordHeartbeat } from '@/lib/team-status-server'

export const dynamic = 'force-dynamic'

/**
 * POST — "this person has a CRM page open and visible" (components/Heartbeat.tsx, at most once a minute). Writes only the caller's
 * own `users.last_seen_at`, at most once a minute (lib/team-status-server.ts recordHeartbeat). A support session never stamps.
 */
export async function POST() {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (ctx.support) return NextResponse.json({ ok: true, result: 'skipped' })
  try {
    const p = ctx.profile as { id: string; org_id: string; last_seen_at?: string | null }
    const result = await recordHeartbeat(createServiceClient(), { id: p.id, org_id: p.org_id, last_seen_at: p.last_seen_at ?? null })
    return NextResponse.json({ ok: true, result })
  } catch (e) {
    console.error('POST /api/me/heartbeat', e)
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}
