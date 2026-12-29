import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { enterBill, saveTerms } from '@/lib/bill-entry-db'
import { loadBillsPage } from '@/lib/bills-page-db'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { createServiceClient } from '@/lib/supabase/service'
import { billsDoor } from '@/lib/trade-bills-db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const signedIn = () => requireAuthApi().then((s) => s.profile, () => null)

/** GET ?paid=1&q=: the company's supplier bills this person may see. The gate is `billsDoor`. */
export async function GET(request: Request) {
  const profile = await signedIn()
  if (!profile) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const p = new URL(request.url).searchParams
  try {
    const r = await loadBillsPage(createServiceClient(), profile, { paid: p.get('paid') === '1', search: p.get('q')?.slice(0, 80) })
    return r.ok ? NextResponse.json(r.page) : NextResponse.json({ error: r.error }, { status: r.status })
  } catch (e) {
    console.error('[supplier bills GET]', e)
    return NextResponse.json({ error: 'Could not load the bills. Try again.' }, { status: 500 })
  }
}

/** POST { action: 'enter' | 'terms', ... }: type in one bill, or save when a supplier's bills are due (lib/bill-entry-db.ts). */
export async function POST(request: Request) {
  const profile = await signedIn()
  if (!profile) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const act = body && typeof body === 'object' ? { enter: enterBill, terms: saveTerms }[String(body.action)] : undefined
  try {
    if (!act || !body) {
      // The door answers first, whatever was asked.
      const door = await billsDoor(createServiceClient(), profile)
      return NextResponse.json({ error: door.ok ? 'Unknown action' : door.error }, { status: door.ok ? 400 : door.status })
    }
    const r = await act(createServiceClient(), profile, body)
    if (r.ok) return NextResponse.json(r)
    const { status, ok: _no, ...said } = r
    return NextResponse.json(said, { status })
  } catch (e) {
    console.error('[supplier bills POST]', e)
    return NextResponse.json({ error: 'That did not save. Try again.' }, { status: 500 })
  }
}
