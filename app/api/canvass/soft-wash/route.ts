import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { companyAsksForCard } from '@/lib/online-payments/door-card'
import { dollars, readSoftWashSaleInput, washDayLabel } from '@/lib/soft-wash'
import { loadSoftWashOpenDays, sellSoftWashAtPin, softWashGate, type SoftWashActor } from '@/lib/soft-wash-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * The door soft wash (web canvass app + iPhone app; lib/soft-wash-db.ts is the one tool behind both).
 *  GET  → { enabled, days: [{ date, label }], priceCents, priceLabel } — may this person sell, and the sub's open days now.
 *         `saveCard`: after signing, the rep may offer "Save a card for payment" (/api/canvass/door-card). Sent only while the company's setting is on; older apps ignore it.
 *         Nothing about the homeowner is returned (the app prefills from the pin it already shows, with its own contact rules).
 *  POST { leadId, name, phone?, email, date, priceCents?, requestKey } → { url, proposalNumber, date, priceCents, reused }:
 *         the sale, ready for the homeowner to sign on `url` (the `/q` page). The same requestKey always answers with the same link.
 */
async function actor(): Promise<(SoftWashActor & { support: boolean }) | null> {
  try {
    const { profile, support } = await requireAuthApi()
    return { ...(profile as unknown as SoftWashActor), support: !!support }
  } catch {
    return null
  }
}

export async function GET() {
  const who = await actor()
  if (!who) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createServiceClient()
  const gate = await softWashGate(admin, who)
  // A refusal is an ordinary answer here (the button hides or says "ask the office"), never an error page.
  if (!gate.ok) return NextResponse.json({ enabled: false, reason: gate.status === 404 ? null : gate.error, days: [] })
  try {
    const [{ days }, saveCard] = await Promise.all([loadSoftWashOpenDays(admin, who.org_id, gate.settings), who.support ? false : companyAsksForCard(admin, who.org_id)])
    return NextResponse.json({ enabled: true, reason: null, ...(saveCard ? { saveCard } : {}), priceCents: gate.settings.priceCents, priceLabel: dollars(gate.settings.priceCents), days: days.map((d) => ({ date: d, label: washDayLabel(d) })) })
  } catch (e) {
    console.error('GET /api/canvass/soft-wash open days failed', e)
    return NextResponse.json({ error: 'Could not check the wash days. Try again.' }, { status: 503 })
  }
}

export async function POST(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const who = await actor()
  if (!who) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const input = readSoftWashSaleInput(await request.json().catch(() => null))
  if ('error' in input) return NextResponse.json({ error: input.error }, { status: 400 })
  try {
    const r = await sellSoftWashAtPin(createServiceClient(), who, input)
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    return NextResponse.json({ url: r.url, proposalNumber: r.proposalNumber, date: r.date, dateLabel: washDayLabel(r.date), priceCents: r.priceCents, reused: r.reused }, { status: r.reused ? 200 : 201 })
  } catch (e) {
    console.error('POST /api/canvass/soft-wash failed', e)
    return NextResponse.json({ error: 'Could not finish the sale. Try again.' }, { status: 500 })
  }
}
