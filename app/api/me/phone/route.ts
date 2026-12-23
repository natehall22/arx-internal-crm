import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { formatPhoneDashed } from '@/lib/format'
import { OWN_PHONE_AUDIT } from '@/lib/signing/in-person-rules'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * Your own phone number (Team page → your card). Self only: the row written is always the signed-in person's, never an id from the
 * request. Everyone else's number is changed on Settings → Users. Not available in a support session.
 * Each change is written to `permission_audit` (old and new) BEFORE the number: no audit row, no change. The in-person signing
 * guard reads those rows, so a number you just removed still counts as a staff number.
 */
export async function PATCH(request: NextRequest) {
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (auth.support) return NextResponse.json({ error: 'Not available in a support session' }, { status: 403 })
  const body = (await request.json().catch(() => null)) as { phone?: unknown } | null
  if (typeof body?.phone !== 'string') return NextResponse.json({ error: 'Enter a phone number' }, { status: 400 })
  const phone = body.phone.trim()
  const digits = phone.replace(/\D/g, '').length
  if (phone && (phone.length > 30 || !/^[\d\s()+.-]+$/.test(phone) || digits < 10 || digits > 15)) {
    return NextResponse.json({ error: 'Enter a 10 digit phone number' }, { status: 400 })
  }
  const db = orgDb(createServiceClient(), auth.profile.org_id)
  const me = await db.from('users').select('phone').eq('id', auth.profile.id).maybeSingle()
  if (me.error || !me.data) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  const before = (me.data as { phone: string | null }).phone || null
  const after = phone ? formatPhoneDashed(phone) : null
  if (before === after) return NextResponse.json({ ok: true })
  const audit = await db.from('permission_audit').insert({ actor_user_id: auth.profile.id, target_user_id: auth.profile.id, permission_name: OWN_PHONE_AUDIT, action: after ? 'grant' : 'default', before_state: before, after_state: after })
  if (audit.error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  const { error } = await db.from('users').update({ phone: after }).eq('id', auth.profile.id)
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ ok: true })
}
