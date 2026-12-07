import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'

import { platformAppUrl, supportHqOnly } from '@/lib/company-host'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { createServiceClient } from '@/lib/supabase/service'
import { logSupportEvent } from '@/lib/support/access'
import { clearSupportCookie } from '@/lib/support/cookie'
import { supportCookieFrom, verifySupportToken } from '@/lib/support/token'

export const dynamic = 'force-dynamic'

/**
 * POST — leave the support session: logs 'exit' and clears the cookie. Works even when the grant has just ended. `redirect` is where
 * the banner goes next: the platform screen (hq, built from env only) once /support lives only there (SUPPORT_HQ_ONLY), else this
 * address's home, as before (during the overlap staff may have entered from a company address).
 */
export async function POST(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const payload = await verifySupportToken(supportCookieFrom(cookies()), 'session')
  if (payload) {
    try {
      await logSupportEvent(createServiceClient(), { orgId: payload.o, staffUserId: payload.s, actingAsUserId: payload.a, level: payload.l, event: 'exit' })
    } catch (e) {
      console.error('[support] could not log exit', e)
    }
  }
  const platform = supportHqOnly() ? platformAppUrl() : null
  const res = NextResponse.json({ ok: true, redirect: platform ? `${platform}/support` : '/' })
  clearSupportCookie(res, new URL(request.url).protocol === 'https:')
  return res
}
