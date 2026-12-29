import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { createServiceClient } from '@/lib/supabase/service'
import { billsAccess, doBillAction, loadBillsView } from '@/lib/trade-bills-db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const signedIn = () => requireAuthApi().then((s) => s.profile, () => null)

/** GET: the house's vendor bills (lib/trade-bills-db.ts). Money people only; the gate is `billsAccess`. */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const profile = await signedIn()
  if (!profile) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createServiceClient()
  try {
    const access = await billsAccess(admin, profile, params.id)
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })
    return NextResponse.json(await loadBillsView(access.ctx))
  } catch (e) {
    console.error('[bills GET]', params.id, e)
    return NextResponse.json({ error: 'Could not load the bills. Try again.' }, { status: 500 })
  }
}

/** POST { action, bill_id, ... }: one action of BILL_ACTIONS; the gate is asked inside. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const profile = await signedIn()
  if (!profile) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  try {
    const r = await doBillAction(createServiceClient(), profile, params.id, body.action, body)
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error, openCents: r.openCents, needsConfirm: r.needsConfirm }, { status: r.status })
  } catch (e) {
    console.error('[bills POST]', params.id, e)
    return NextResponse.json({ error: 'That did not save. Try again.' }, { status: 500 })
  }
}
