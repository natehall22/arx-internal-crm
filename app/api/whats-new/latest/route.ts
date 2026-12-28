import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { listMarker, seenCookieName } from '@/lib/product-updates'
import { hasUnseenUpdate } from '@/lib/product-updates-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * GET: is there a product update the caller can open and has not seen (the menu's dot)? POST: they opened What's new.
 * Seen is one cookie per person, set by the server (a script-set cookie only lasts a week on iPhone). No database write.
 */
async function caller() {
  try {
    return await requireAuthApi()
  } catch {
    return null
  }
}

export async function GET() {
  const auth = await caller()
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const seen = cookies().get(seenCookieName(auth.profile.id))?.value
    const unseen = await hasUnseenUpdate(createServiceClient(), auth.authUser.id, auth.profile, seen)
    return NextResponse.json({ unseen })
  } catch (e) {
    console.error('GET /api/whats-new/latest', e)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const auth = await caller()
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const res = NextResponse.json({ ok: true })
  res.cookies.set(seenCookieName(auth.profile.id), listMarker(), {
    path: '/', httpOnly: true, sameSite: 'lax', secure: req.url.startsWith('https'), maxAge: 400 * 24 * 60 * 60,
  })
  return res
}
