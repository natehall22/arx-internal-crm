import type { SupabaseClient } from '@supabase/supabase-js'
import { type NextRequest, NextResponse } from 'next/server'

import { endAllConnections } from '@/lib/ai-connector/store'
import { createServiceClient } from '@/lib/supabase/service'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'
import { isExpired, refreshSupabaseSession, writeSessionCookies, type SupabaseSession } from '@/lib/supabase/session-refresh'

export const dynamic = 'force-dynamic'

/** This browser's own signed-in session, if it is the same person's and still good (refreshed when it ran out). It is the one kept. */
async function sessionHere(admin: SupabaseClient, request: NextRequest, userId: string): Promise<{ token: string; refreshed: SupabaseSession | null } | null> {
  const cookie = getSupabaseSessionFromCookieStore(request.cookies)
  if (!cookie?.access_token) return null
  const refreshed = isExpired(cookie.expires_at) && cookie.refresh_token ? await refreshSupabaseSession(cookie.refresh_token) : null
  const token = refreshed?.access_token ?? cookie.access_token
  const { data, error } = await admin.auth.getUser(token)
  return !error && data?.user?.id === userId ? { token, refreshed } : null
}

/**
 * POST — called by the reset-password page right after the new password is saved (the browser saves it at Supabase Auth directly).
 * In this order, so a session someone else still has open cannot connect an AI app again in between:
 *   1. the person is signed out everywhere except this browser (Supabase Auth refuses an ended session's token on the next request);
 *   2. every AI app they had connected is disconnected.
 * The caller proves who they are with the reset link's own access token; it can only ever end the caller's OWN sessions and connections.
 */
export async function POST(request: NextRequest) {
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(\S{20,4096})$/i)?.[1]
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createServiceClient()
  const { data, error } = await admin.auth.getUser(token)
  if (error || !data?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // org-scope-ok: the person's own row, by the id their verified token names; it says which company they are in
  const { data: row, error: readError } = await admin.from('users').select('id, org_id').eq('id', data.user.id).maybeSingle()
  if (readError) return NextResponse.json({ error: 'Try again' }, { status: 503 })

  const here = await sessionHere(admin, request, data.user.id).catch(() => null)
  const signedOut = await admin.auth.admin.signOut(here?.token ?? token, 'others').then((r) => !r.error, () => false)
  if (!signedOut) console.error('password-changed: other sessions not ended', data.user.id)
  const me = row as { id: string; org_id: string | null } | null
  // Tried twice here: once the other sessions are gone the page's own token may be too, so it cannot ask again.
  const endAi = async () => !me?.org_id || endAllConnections(admin, me.org_id, me.id, 'password_changed')
  const ended = (await endAi()) || (await endAi())

  const res = signedOut && ended ? NextResponse.json({ ok: true, signedInHere: !!here }) : NextResponse.json({ error: 'Try again' }, { status: 503 })
  if (here?.refreshed) writeSessionCookies(res, request.cookies.getAll().map((c) => c.name), here.refreshed, request.url.startsWith('https'))
  return res
}
