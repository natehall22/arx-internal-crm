import { NextResponse } from 'next/server'

import { requireTimeOfficeApi } from '@/lib/time-tracking-access'
import { decideLateTap, listLateTaps, loadClockConfig } from '@/lib/time-tracking-db'

export const dynamic = 'force-dynamic'
// Applying a tap re-syncs payroll hours and labor cost like any tap.
export const maxDuration = 60

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET — crew link taps that came in past the backdating cap and wait for the office (payroll admins). */
export async function GET() {
  const a = await requireTimeOfficeApi()
  if (a.error) return a.error
  const [taps, config] = await Promise.all([listLateTaps(a.admin, a.profile.org_id), loadClockConfig(a.admin, a.profile.org_id)])
  return NextResponse.json({ taps, timeZone: config.timeZone }, { headers: { 'Cache-Control': 'no-store' } })
}

/** POST { id, decision: 'apply' | 'dismiss' } — apply the tap as the crew sent it (flagged), or dismiss it. */
export async function POST(request: Request) {
  const a = await requireTimeOfficeApi()
  if (a.error) return a.error
  const body = (await request.json().catch(() => null)) as { id?: unknown; decision?: unknown } | null
  if (typeof body?.id !== 'string' || !UUID.test(body.id) || (body.decision !== 'apply' && body.decision !== 'dismiss')) {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }
  const r = await decideLateTap(a.admin, a.profile.org_id, body.id, body.decision, a.profile.id)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true, ...(r.note ? { note: r.note } : {}) })
}
