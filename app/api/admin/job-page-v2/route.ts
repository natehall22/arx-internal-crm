import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { isOwnerProfile } from '@/lib/super-admin'
import { setUserPref } from '@/lib/user-prefs'
import { createServiceClient } from '@/lib/supabase/service'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const dynamic = 'force-dynamic'

/**
 * Turn the new job page (Crews · Materials · Money · Notes · Files) on or off for ONE person: users.ui_prefs.jobPageV2.
 * POST { userId?, enabled } - owners only. No userId = yourself. Off for everyone by default.
 */
export async function POST(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isOwnerProfile(profile)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(request.headers.get('content-type') ?? '').includes('application/json')) {
    return NextResponse.json({ error: 'JSON only' }, { status: 415 })
  }
  const body = (await request.json().catch(() => null)) as { userId?: unknown; enabled?: unknown } | null
  if (typeof body?.enabled !== 'boolean') return NextResponse.json({ error: 'enabled (true/false) is required' }, { status: 400 })
  const targetId = typeof body.userId === 'string' && body.userId ? body.userId : profile.id
  // Not an id at all = no such person (a bad id would otherwise reach Postgres as a type error, a 500).
  if (!UUID_RE.test(targetId)) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  const { ok, found } = await setUserPref(createServiceClient(), { userId: targetId, orgId: profile.org_id }, 'jobPageV2', body.enabled)
  if (!found && ok) return NextResponse.json({ error: 'User not found' }, { status: 404 })
  if (!ok) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ ok: true, userId: targetId, enabled: body.enabled })
}
