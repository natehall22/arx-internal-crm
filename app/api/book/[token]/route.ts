import { NextResponse } from 'next/server'

import { bookFromLink, loadBookingSlots, resolvePublicCheckupBookingLink } from '@/lib/checkup-self-booking'
import { clientIpFromRequest, consumePublicEstimateRateLimit } from '@/lib/public-estimate-rate-limit'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }
const INACTIVE = { error: 'This link is not active' }

/** Same limits shape as the quote link: per address first (before any database read), then per link. */
function limited(key: string, limit: number) {
  const r = consumePublicEstimateRateLimit({ key, limit, windowMs: 10 * 60_000 })
  return r.ok ? null : NextResponse.json({ error: 'Too many tries. Please wait a few minutes.' }, { status: 429, headers: { 'Retry-After': String(r.retryAfterSec), ...NO_STORE } })
}

/** Customer checkup booking (no login; the link is the key and works only on its company's own address): the times to pick from. */
export async function GET(request: Request, { params }: { params: { token: string } }) {
  try {
    const ip = clientIpFromRequest(request)
    const byIp = limited(`book-slots:${ip}`, 40)
    if (byIp) return byIp
    const admin = createServiceClient()
    const link = await resolvePublicCheckupBookingLink(admin, params.token)
    if (!link) return NextResponse.json(INACTIVE, { status: 404, headers: NO_STORE })
    const byLink = limited(`book-slots-link:${link.id}`, 30)
    if (byLink) return byLink
    const res = await loadBookingSlots(admin, link)
    if (!res.ok) return NextResponse.json({ unavailable: res.reason === 'unavailable', notOpen: res.reason === 'not_open' }, { status: 200, headers: NO_STORE })
    return NextResponse.json({ days: res.days }, { headers: NO_STORE })
  } catch (e) {
    console.error('GET /api/book/[token] failed', e)
    return NextResponse.json({ unavailable: true }, { status: 200, headers: NO_STORE })
  }
}

/** The customer picked a time. Body: { date: 'YYYY-MM-DD', start: 'HH:MM' }. Checked again here; a retry of the same time is one booking. */
export async function POST(request: Request, { params }: { params: { token: string } }) {
  try {
    const ip = clientIpFromRequest(request)
    const byIp = limited(`book:${ip}`, 20)
    if (byIp) return byIp
    const admin = createServiceClient()
    const link = await resolvePublicCheckupBookingLink(admin, params.token)
    if (!link) return NextResponse.json(INACTIVE, { status: 404, headers: NO_STORE })
    const byLink = limited(`book-link:${link.id}`, 10)
    if (byLink) return byLink
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const res = await bookFromLink(admin, link, { date: body.date, start: body.start })
    if (res.ok) return NextResponse.json({ ok: true, booked: res.booked }, { headers: NO_STORE })
    if (res.reason === 'already_booked') return NextResponse.json({ alreadyBooked: true, booked: res.booked }, { status: 409, headers: NO_STORE })
    if (res.reason === 'unavailable') return NextResponse.json({ unavailable: true }, { status: 503, headers: NO_STORE })
    if (res.reason === 'closed') return NextResponse.json({ notOpen: true }, { status: 409, headers: NO_STORE })
    return NextResponse.json({ taken: true }, { status: 409, headers: NO_STORE })
  } catch (e) {
    console.error('POST /api/book/[token] failed', e)
    return NextResponse.json({ unavailable: true }, { status: 503, headers: NO_STORE })
  }
}
