import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { orgAppUrl } from '@/lib/company-links'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { clientIpFromRequest, consumePublicEstimateRateLimit } from '@/lib/public-estimate-rate-limit'
import { softWashInPerson, softWashInPersonView } from '@/lib/soft-wash-in-person'
import type { SoftWashActor } from '@/lib/soft-wash-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * GET ?token=… (the iPhone app: what the customer is shown before signing, lib/soft-wash-in-person.ts `softWashInPersonView`). Same
 * rep-only gate as the POST; the web reads the same facts from the `/q` page itself.
 */
export async function GET(request: Request) {
  let who: SoftWashActor
  try {
    who = (await requireAuthApi()).profile as unknown as SoftWashActor
  } catch {
    return NextResponse.json({ error: 'Sign in on this phone first' }, { status: 401 })
  }
  try {
    const r = await softWashInPersonView(createServiceClient(), who, new URL(request.url).searchParams.get('token'))
    return NextResponse.json(r.body, { status: r.status, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (e) {
    console.error('GET /api/canvass/soft-wash/in-person failed', e)
    return NextResponse.json({ error: 'Could not load the agreement. Try again.' }, { status: 500 })
  }
}

/**
 * The door soft wash signed on the rep's phone (lib/soft-wash-in-person.ts). Signed-in rep only (the customer signs on the rep's
 * device, so the rep's session is the key, never the link alone). POST { action: 'check' | 'code' | 'sign', token, customerEmail,
 * customerPhone?, readAloud, gps?, consent, code?, photo?, typedName, selectedIds, fingerprint, agreed, signature }.
 */
export async function POST(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let who: SoftWashActor
  try {
    who = (await requireAuthApi()).profile as unknown as SoftWashActor
  } catch {
    return NextResponse.json({ error: 'Sign in on this phone first' }, { status: 401 })
  }
  const limited = consumePublicEstimateRateLimit({ key: `softwash-in-person:${who.id}`, limit: 40, windowMs: 10 * 60_000 })
  if (!limited.ok) return NextResponse.json({ error: 'Too many tries. Wait a few minutes.' }, { status: 429, headers: { 'Retry-After': String(limited.retryAfterSec) } })
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  try {
    const token = typeof body.token === 'string' ? body.token : ''
    const r = await softWashInPerson(createServiceClient(), who, body, { ip: clientIpFromRequest(request), userAgent: request.headers.get('user-agent'), pageUrl: token ? `${await orgAppUrl(who.org_id)}/q/${token}` : null })
    return NextResponse.json(r.body, { status: r.status })
  } catch (e) {
    console.error('POST /api/canvass/soft-wash/in-person failed', e)
    return NextResponse.json({ error: 'Could not finish that. Try again.' }, { status: 500 })
  }
}
