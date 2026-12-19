import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadDailyWelcome, stampDailyWelcome } from '@/lib/daily-welcome-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** The daily welcome card (lib/daily-welcome.ts). GET: today's card or `{ show: false }`; no writes. */
export async function GET() {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const welcome = await loadDailyWelcome(createServiceClient(), { id: ctx.profile.id, org_id: ctx.profile.org_id, full_name: ctx.profile.full_name, ui_prefs: ctx.profile.ui_prefs }, { support: Boolean(ctx.support) })
    return NextResponse.json(welcome ? { show: true, welcome } : { show: false })
  } catch (e) {
    console.error('GET /api/me/welcome', e)
    return NextResponse.json({ show: false })
  }
}

/** POST: the card was shown — remember today for this person on every device. Never stamps for a support session. */
export async function POST() {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (ctx.support) return NextResponse.json({ ok: false })
  try {
    const { ok } = await stampDailyWelcome(createServiceClient(), { id: ctx.profile.id, org_id: ctx.profile.org_id })
    return NextResponse.json({ ok })
  } catch (e) {
    console.error('POST /api/me/welcome', e)
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}
