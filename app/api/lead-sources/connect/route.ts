import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { addTurnedAwayPerson, loadConnectWebsite, markDoorsFixed, removeTurnedAwayPerson, saveRequestPageChoices, testDoor } from '@/lib/connect-website'
import { canEditLeadIntake } from '@/lib/lead-intake'
import { setRequestPage } from '@/lib/request-page-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

/**
 * Admin → Campaigns → Connect your website. Admins and owners only (it holds the details of people who were turned away, and turns a
 * public page on). Every read and write is pinned to the caller's company.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function who() {
  try {
    const { profile } = await requireAuthApi()
    if (!canEditLeadIntake(profile)) return NextResponse.json({ error: 'Only admins and owners can connect your website.' }, { status: 403 })
    return profile
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}

export async function GET(request: NextRequest) {
  const profile = await who()
  if (profile instanceof NextResponse) return profile
  try {
    return NextResponse.json(await loadConnectWebsite(createServiceClient(), profile.org_id, { people: Math.min(2000, Number(request.nextUrl.searchParams.get('people')) || 0) }), { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('connect website: load failed', { orgId: profile.org_id, message: (e as { message?: string })?.message })
    return NextResponse.json({ error: 'Could not load. Please try again.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const profile = await who()
  if (profile instanceof NextResponse) return profile
  const sent: unknown = await request.json().catch(() => null)
  if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return NextResponse.json({ error: 'Nothing to do' }, { status: 400 })
  const body = sent as Record<string, unknown>
  const admin = createServiceClient()
  const org = profile.org_id
  const id = typeof body.id === 'string' && UUID_RE.test(body.id) ? body.id : null
  try {
    let done: { ok: true } | { ok: false; status: number; error: string }
    if (body.action === 'page' && typeof body.on === 'boolean') {
      const { error } = await setRequestPage(admin, org, body.on, profile.id)
      done = error ? { ok: false, status: 409, error } : { ok: true }
    } else if (body.action === 'choices') done = await saveRequestPageChoices(admin, org, { services: body.services, dailyCap: body.dailyCap })
    else if (body.action === 'fixed') done = await markDoorsFixed(admin, org, profile.id, body.seenAt)
    else if (body.action === 'test' && id) done = await testDoor(admin, org, id, { id: profile.id, email: typeof profile.email === 'string' && profile.email.includes('@') ? profile.email : null })
    else if (body.action === 'add' && id) done = await addTurnedAwayPerson(admin, org, id, profile.id)
    else if (body.action === 'remove' && id) done = await removeTurnedAwayPerson(admin, org, id, profile.id)
    else done = { ok: false, status: 400, error: 'Nothing to do' }
    return done.ok ? NextResponse.json(done) : NextResponse.json({ error: done.error }, { status: done.status })
  } catch (e) {
    console.error('connect website: action failed', { orgId: org, action: String(body.action), message: (e as { message?: string })?.message })
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
  }
}
