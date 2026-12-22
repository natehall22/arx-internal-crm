import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { REPORT_LINK_SETTINGS_KEY, loadReportLinkSettings, parseReportLinkPatch } from '@/lib/inspection-report/share-link'
import { mergeOrgSettings } from '@/lib/org-settings'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

async function owner() {
  try {
    const { profile } = await requireAuthApi()
    return isSuperAdmin(profile as never) ? { orgId: profile.org_id as string } : (NextResponse.json({ error: 'Forbidden' }, { status: 403 }) as Response)
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) as Response
  }
}

/** GET — how long inspection report links work (owners). */
export async function GET() {
  const ctx = await owner()
  if (ctx instanceof Response) return ctx
  return NextResponse.json({ settings: await loadReportLinkSettings(createServiceClient(), ctx.orgId) })
}

/** PATCH { expiryMonths: 3 | 6 | 12 | 24 | null } — owners. null = links never run out (the default). */
export async function PATCH(request: Request) {
  const ctx = await owner()
  if (ctx instanceof Response) return ctx
  const parsed = parseReportLinkPatch(await request.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const { error } = await mergeOrgSettings(createServiceClient(), ctx.orgId, parsed.set, { path: [REPORT_LINK_SETTINGS_KEY] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ ok: true, settings: parsed.set })
}
