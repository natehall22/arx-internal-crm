import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { GOPHER_SETTINGS_KEY, parseGopherPatch, readGopherSettings } from '@/lib/gopher/settings'
import { GOPHER_FEATURE } from '@/lib/gopher/suggestions'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { mergeOrgSettings } from '@/lib/org-settings'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Owners of a company that has the paid add-on. */
async function ownerAuth() {
  let profile: Awaited<ReturnType<typeof requireAuthApi>>['profile']
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!(await isOrgFeatureOn(profile.org_id, GOPHER_FEATURE))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can change this' }, { status: 403 })
  return { admin: createServiceClient(), orgId: profile.org_id }
}

async function current(admin: ReturnType<typeof createServiceClient>, orgId: string) {
  const { data, error } = await admin.from('orgs').select(`stored:settings->${GOPHER_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
  if (error) throw new Error(error.message)
  return readGopherSettings((data as { stored?: unknown } | null)?.stored)
}

export async function GET() {
  const ctx = await ownerAuth()
  if (ctx instanceof Response) return ctx
  return NextResponse.json({ settings: await current(ctx.admin, ctx.orgId) })
}

/** PATCH { gopher: { minHomes?: 8, … } } — a per-key merge at path ['gopher']. */
export async function PATCH(request: Request) {
  const ctx = await ownerAuth()
  if (ctx instanceof Response) return ctx
  const parsed = parseGopherPatch(await request.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const { error } = await mergeOrgSettings(ctx.admin, ctx.orgId, parsed.set, { path: [GOPHER_SETTINGS_KEY] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ settings: await current(ctx.admin, ctx.orgId) })
}
