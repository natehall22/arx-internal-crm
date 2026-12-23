import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * Your own phone number (Team page → your card). Self only: the row written is always the signed-in person's, never an id from the
 * request. Everyone else's number is changed on Settings → Users. Not available in a support session.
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
  const { error } = await orgDb(createServiceClient(), auth.profile.org_id).from('users').update({ phone: phone || null }).eq('id', auth.profile.id)
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ ok: true })
}
