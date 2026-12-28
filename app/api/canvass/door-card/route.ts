import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { doorCardStep, giveDoorCardLink } from '@/lib/door-sale-card'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { consumePublicEstimateRateLimit } from '@/lib/public-estimate-rate-limit'
import type { SoftWashActor } from '@/lib/soft-wash-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const answer = (status: number, body: Record<string, unknown>) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

async function rep(): Promise<SoftWashActor | NextResponse> {
  try {
    const { profile, support } = await requireAuthApi()
    return support ? answer(403, { error: 'Not available in a support session' }) : (profile as unknown as SoftWashActor)
  } catch {
    return answer(401, { error: 'Unauthorized' })
  }
}

/**
 * "Save a card for payment" after a door sale is signed (iPhone app and the web canvass flow; rules: lib/door-sale-card.ts).
 *  GET  ?token=<the sale's signing link token>[&check=1] → { state, when?, canText? }; the open screen asks with check=1.
 *  POST { token, mode: 'qr' | 'text' } → { url } to show as a QR code, or { message } once the server texted the customer.
 */
export async function GET(request: Request) {
  const who = await rep()
  if (who instanceof NextResponse) return who
  try {
    const q = new URL(request.url).searchParams
    const r = await doorCardStep(createServiceClient(), who, q.get('token'), q.get('check') === '1')
    return answer(r.status, r.body)
  } catch (e) {
    console.error('GET /api/canvass/door-card failed', e)
    return answer(503, { error: 'Could not check the card. Try again.' })
  }
}

export async function POST(request: Request) {
  if (crossSiteWrite(request)) return answer(403, { error: 'Forbidden' })
  const who = await rep()
  if (who instanceof NextResponse) return who
  const limited = consumePublicEstimateRateLimit({ key: `door-card:${who.id}`, limit: 40, windowMs: 10 * 60_000 })
  if (!limited.ok) return answer(429, { error: 'Too many tries. Wait a few minutes.' })
  const body = ((await request.json().catch(() => null)) ?? {}) as { token?: unknown; mode?: unknown }
  if (body.mode !== 'qr' && body.mode !== 'text') return answer(400, { error: 'Pick text or QR code' })
  try {
    const r = await giveDoorCardLink(createServiceClient(), who, body.token, body.mode)
    return answer(r.status, r.body)
  } catch (e) {
    console.error('POST /api/canvass/door-card failed', e)
    return answer(503, { error: 'Could not make the link. Try again.' })
  }
}
