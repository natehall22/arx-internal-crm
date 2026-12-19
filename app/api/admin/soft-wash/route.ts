import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { loadSubCrews } from '@/lib/org-crew-list'
import { mergeOrgSettings } from '@/lib/org-settings'
import { templateOfferedOnQuote } from '@/lib/quotes/recurring'
import { loadTemplates } from '@/lib/service-plans-db'
import { SOFT_WASH_SETTINGS_KEY, parseSoftWashPatch, readSoftWashSettings } from '@/lib/soft-wash'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Settings → Soft wash (the door soft wash setup, lib/soft-wash.ts). Owners only: it sets the price reps sell at and who does the work. */
async function owner(request: Request | null) {
  if (request && crossSiteWrite(request)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  }
  if (!isSuperAdmin(profile as never)) return { error: NextResponse.json({ error: 'Only owners can change the soft wash setup' }, { status: 403 }) } as const
  return { admin: createServiceClient(), orgId: profile.org_id as string } as const
}

/** The plan types a soft wash can be sold on: active, billed per visit, takes a typed price. */
async function choices(admin: ReturnType<typeof createServiceClient>, orgId: string) {
  const [{ templates }, subs] = await Promise.all([loadTemplates(admin, orgId, { activeOnly: true }), loadSubCrews(admin, orgId)])
  return {
    templates: templates.filter((t) => t.billing_basis === 'per_visit' && templateOfferedOnQuote({ active: t.active, billing_basis: t.billing_basis, allowCustom: t.pricing.allowCustom })).map((t) => ({ id: t.id, name: t.name })),
    subs: subs.map((s) => ({ id: s.id, name: s.name })),
  }
}

async function view(admin: ReturnType<typeof createServiceClient>, orgId: string) {
  const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  if (error) throw new Error(`soft wash: read settings: ${error.message}`)
  return { settings: readSoftWashSettings((data as { settings?: unknown } | null)?.settings), ...(await choices(admin, orgId)) }
}

export async function GET() {
  const o = await owner(null)
  if ('error' in o) return o.error
  try {
    return NextResponse.json(await view(o.admin, o.orgId))
  } catch {
    return NextResponse.json({ error: 'Could not load the settings' }, { status: 503 })
  }
}

/** PATCH { softWash: { templateId?, subId?, weekdays?, maxPerDay?, priceCents?, terms? } } (null / '' clears an id or the terms). */
export async function PATCH(request: Request) {
  const o = await owner(request)
  if ('error' in o) return o.error
  const parsed = parseSoftWashPatch(await request.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  if (typeof parsed.set.templateId === 'string' || typeof parsed.set.subId === 'string') {
    let c
    try {
      c = await choices(o.admin, o.orgId)
    } catch {
      return NextResponse.json({ error: 'Could not check your plan types and subs. Try again.' }, { status: 503 })
    }
    if (typeof parsed.set.templateId === 'string' && !c.templates.some((t) => t.id === parsed.set.templateId)) return NextResponse.json({ error: 'Pick a plan type billed per visit that takes a typed price' }, { status: 400 })
    if (typeof parsed.set.subId === 'string' && !c.subs.some((s) => s.id === parsed.set.subId)) return NextResponse.json({ error: 'Pick one of your active subs' }, { status: 400 })
  }
  const { error } = await mergeOrgSettings(o.admin, o.orgId, parsed.set, { path: [SOFT_WASH_SETTINGS_KEY], remove: parsed.remove })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  try {
    return NextResponse.json({ ok: true, ...(await view(o.admin, o.orgId)) })
  } catch {
    return NextResponse.json({ ok: true })
  }
}
