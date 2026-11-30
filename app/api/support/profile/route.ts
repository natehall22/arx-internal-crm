import { NextResponse } from 'next/server'

import { createServiceClient } from '@/lib/supabase/service'
import { previewCompanyProfile, setCompanyProfile } from '@/lib/support/profile'
import { requirePlatformStaffApi } from '@/lib/support/staff'

export const dynamic = 'force-dynamic'

/**
 * GET ?orgId=&to=<profile id>&resetFeatures=1 — exactly what switching that company would change. Reads only.
 * Platform staff only (anyone else: 404), like /api/support/plans. No support grant needed. A company's own owner has no door here
 * (the company side of the profile is read-only).
 */
export async function GET(request: Request) {
  const staff = await requirePlatformStaffApi(request)
  if ('error' in staff) return staff.error
  const url = new URL(request.url)
  const result = await previewCompanyProfile(createServiceClient(), url.searchParams.get('orgId'), url.searchParams.get('to'), url.searchParams.get('resetFeatures') === '1')
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ plan: result.plan, fingerprint: result.fingerprint })
}

/** POST { orgId, profile, resetFeatures?, fingerprint } — apply (fingerprint from the preview; refused 409 if the company changed since). Never deletes data. Logged before it runs and again with the outcome. */
export async function POST(request: Request) {
  const staff = await requirePlatformStaffApi(request)
  if ('error' in staff) return staff.error
  const body = (await request.json().catch(() => null)) as { orgId?: unknown; profile?: unknown; resetFeatures?: unknown; fingerprint?: unknown } | null
  if (!body) return NextResponse.json({ error: 'Choose a company and a profile' }, { status: 400 })
  const result = await setCompanyProfile(createServiceClient(), { orgId: body.orgId, staffUserId: staff.ctx.authUser.id, profile: body.profile, resetFeatures: body.resetFeatures, fingerprint: body.fingerprint })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true, plan: result.plan, warning: result.warning })
}
