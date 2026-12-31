import type { NextRequest } from 'next/server'

import { dbRateGate } from '@/lib/ai-connector/rate-limit'
import { hqJson, resolveHq } from '@/lib/hq/access'
import { normalizeTotpCode, verifiedFactors } from '@/lib/mfa'
import { enrollTotp, listOwnFactors, verifyTotp } from '@/lib/mfa-server'
import { PRODUCT_NAME } from '@/lib/product'
import { createServiceClient } from '@/lib/supabase/service'
import { writeSessionCookies } from '@/lib/supabase/session-refresh'

export const dynamic = 'force-dynamic'

/**
 * The code step of HQ sign-in, on the same Supabase calls as the company one (lib/mfa-server.ts). Answers only someone who passed every
 * other HQ check. No backup codes and no reset here: a lost phone is put right by the other owner in the Supabase dashboard.
 */
export async function POST(req: NextRequest) {
  const r = await resolveHq()
  if (r.status !== 'two_step') return r.status === 'off' ? hqJson({ error: 'Not found' }, 404) : hqJson({ error: 'Please sign in again.' }, 401)
  const body = (await req.json().catch(() => null)) as { action?: unknown; factorId?: unknown; code?: unknown } | null

  const factors = await listOwnFactors(r.accessToken)
  if (!factors) return hqJson({ error: 'Please sign in again.' }, 401)
  const own = verifiedFactors({ factors })

  if (body?.action === 'enroll') {
    if (own.length > 0) return hqJson({ error: 'Enter the code from your app.' }, 403)
    const e = await enrollTotp(r.accessToken, `${PRODUCT_NAME} HQ`)
    return e.ok ? hqJson({ factorId: e.data.factorId, uri: e.data.uri || null, secret: e.data.secret }) : hqJson({ error: 'Could not start. Try again.' }, 502)
  }

  if (body?.action === 'verify') {
    const code = normalizeTotpCode(body.code)
    if (!code) return hqJson({ error: 'Enter the 6-digit code from your app.' }, 400)
    const gate = await dbRateGate(createServiceClient())(`hq:two-step:${r.person.id}`, 10, 900)
    if (!gate.ok) return hqJson({ error: 'Too many tries. Wait 15 minutes and try again.' }, 429)
    // Someone who has an app signs in with THAT app; a half-finished set-up never stands in for it.
    const factor = own[0] ?? factors.find((f) => f.id === body.factorId)
    if (!factor) return hqJson({ error: 'Start again.' }, 409)
    const v = await verifyTotp(r.accessToken, factor.id, code)
    if (!v.ok) return hqJson({ error: v.status >= 500 ? 'Could not check the code. Try again.' : 'That code did not work. Try the newest one.' }, v.status >= 500 ? 502 : 400)
    const res = hqJson({ ok: true })
    writeSessionCookies(res, req.cookies.getAll().map((c) => c.name), v.data, req.url.startsWith('https'))
    return res
  }
  return hqJson({ error: 'Invalid request' }, 400)
}
