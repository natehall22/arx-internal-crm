import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { doFundingAction, fundingAccess, loadFundingPlan } from '@/lib/funding/plan-db'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const signedIn = () => requireAuthApi().then((s) => s.profile, () => null)
const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

/** GET: the job's funding plan (lib/funding/plan-db.ts). Billing people only; the gate is `fundingAccess`. */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const profile = await signedIn()
  if (!profile) return unauthorized()
  const admin = createServiceClient()
  try {
    const access = await fundingAccess(admin, profile, params.id)
    if (!access.ok) return NextResponse.json({ error: access.error, code: access.code }, { status: access.status })
    return NextResponse.json(await loadFundingPlan(access.ctx))
  } catch (e) {
    console.error('[funding GET]', params.id, e)
    return NextResponse.json({ error: 'Could not load the funding plan. Try again.' }, { status: 500 })
  }
}

/** POST { action, ... }: one action of FUNDING_ACTIONS; the gate is asked inside. Answers with the plan as it is now. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const profile = await signedIn()
  if (!profile) return unauthorized()
  const admin = createServiceClient()
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  try {
    const r = await doFundingAction(admin, profile, params.id, body.action, body)
    if (!r.ok) return NextResponse.json({ error: r.error, code: r.code }, { status: r.status })
    // Saved. A plan that then can't be read is not a failed save: the screen reads it again.
    const plan = await loadFundingPlan({ admin, orgId: profile.org_id, jobId: params.id }).catch((e) => { console.error('[funding POST] saved, not re-read', params.id, e); return null })
    return NextResponse.json({ ...r, plan })
  } catch (e) {
    console.error('[funding POST]', params.id, e)
    return NextResponse.json({ error: 'Could not save. Try again.' }, { status: 500 })
  }
}
