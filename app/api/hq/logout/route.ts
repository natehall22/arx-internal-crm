import { NextResponse, type NextRequest } from 'next/server'

import { isHqHost } from '@/lib/hq/host'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'
import { clearSessionCookies, revokeSupabaseSession } from '@/lib/supabase/session-refresh'

export const dynamic = 'force-dynamic'

/** Ends this browser's HQ session, at Supabase too. */
export async function POST(req: NextRequest) {
  if (!isHqHost(req.headers.get('host'))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  await revokeSupabaseSession(getSupabaseSessionFromCookieStore(req.cookies))
  const res = new NextResponse(null, { status: 303, headers: { location: '/hq/login', 'cache-control': 'no-store' } })
  clearSessionCookies(res, req.cookies.getAll().map((c) => c.name), req.url.startsWith('https'))
  return res
}
