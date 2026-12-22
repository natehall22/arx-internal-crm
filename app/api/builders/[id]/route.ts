import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadBuilderPanel, resolveBuilderViewAccess } from '@/lib/builders-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * GET /api/builders/[id] — one builder's side panel (Sell → Builders). Staff who may see customers, never field roles; the builder is
 * loaded company-scoped and checked against the viewer (404 otherwise). Money is in the answer only for office / owners (decided in
 * loadBuilderPanel, server side).
 */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const access = await resolveBuilderViewAccess(admin, auth.profile, auth.authUser.id)
  if (!access) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  try {
    const panel = await loadBuilderPanel(admin, access, params.id)
    if (!panel) return NextResponse.json({ error: 'Builder not found' }, { status: 404 })
    return NextResponse.json({ panel }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('[builders] panel failed', e)
    return NextResponse.json({ error: 'Couldn’t load this builder right now.' }, { status: 500 })
  }
}
