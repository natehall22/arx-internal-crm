import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { loadSubCrews } from '@/lib/org-crew-list'
import { mergeOrgSettings } from '@/lib/org-settings'
import { templateOfferedOnQuote } from '@/lib/quotes/recurring'
import { loadTemplates } from '@/lib/service-plans-db'
import { SOFT_WASH_KEY_PREFIX, SOFT_WASH_SETTINGS_KEY, parseSoftWashPatch, readSoftWashSettings } from '@/lib/soft-wash'
import { chunks } from '@/lib/id-chunks'
import { orgDb } from '@/lib/supabase/org-db'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'
import { loadUpcomingSoftWashVisits, moveUpcomingSoftWashVisits } from '@/lib/soft-wash-db'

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
  return { admin: createServiceClient(), orgId: profile.org_id as string, userId: profile.id as string } as const
}

/** The plan types a soft wash can be sold on: active, billed per visit, takes a typed price. */
async function choices(admin: ReturnType<typeof createServiceClient>, orgId: string) {
  const [{ templates }, subs] = await Promise.all([loadTemplates(admin, orgId, { activeOnly: true }), loadSubCrews(admin, orgId)])
  return {
    templates: templates.filter((t) => t.billing_basis === 'per_visit' && templateOfferedOnQuote({ active: t.active, billing_basis: t.billing_basis, allowCustom: t.pricing.allowCustom })).map((t) => ({ id: t.id, name: t.name })),
    subs: subs.map((s) => ({ id: s.id, name: s.name })),
  }
}

/**
 * Is this plan type already sold some other way (a quote that is not a door soft wash, or a recurring plan)? The door soft wash needs
 * its own plan type so its counts and its sub's days are never mixed with ordinary plans. Read errors throw (the save refuses).
 */
async function templateUsedElsewhere(admin: ReturnType<typeof createServiceClient>, orgId: string, templateId: string): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const { data: plans, error: pErr } = await db.from('service_plans').select('id, one_off').eq('template_id', templateId).limit(200)
  if (pErr) throw new Error(pErr.message)
  if (((plans ?? []) as Array<{ one_off: boolean | null }>).some((p) => p.one_off !== true)) return true
  const { data: lines, error: lErr } = await db.from('proposal_line_items').select('proposal_id').eq('service_plan_template_id', templateId).limit(500)
  if (lErr) throw new Error(lErr.message)
  const ids = Array.from(new Set(((lines ?? []) as Array<{ proposal_id: string }>).map((l) => l.proposal_id)))
  for (const part of chunks(ids)) {
    const { data: props, error } = await db.from('proposals').select('id, estimate_source_key').in('id', part)
    if (error) throw new Error(error.message)
    if (((props ?? []) as Array<{ estimate_source_key: string | null }>).some((x) => !(x.estimate_source_key ?? '').startsWith(SOFT_WASH_KEY_PREFIX))) return true
  }
  return false
}

async function view(admin: ReturnType<typeof createServiceClient>, orgId: string) {
  const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  if (error) throw new Error(`soft wash: read settings: ${error.message}`)
  // Upcoming soft wash visits on no crew: the card says "N upcoming washes will go to <sub>" before a sub is picked. Unreadable = null.
  const settings = readSoftWashSettings((data as { settings?: unknown } | null)?.settings)
  const count = (crew: string | null) => loadUpcomingSoftWashVisits(admin, orgId, crew).then((v) => v.length).catch((e) => (console.error('soft wash: upcoming count failed', e), null))
  // ...and on the current sub: a change of sub asks whether those move too ("N upcoming washes on <A> — move them to <B>?").
  const [unassignedUpcoming, subUpcoming] = await Promise.all([count(null), settings.subId ? count(settings.subId) : Promise.resolve(0)])
  return { settings, unassignedUpcoming, subUpcoming, ...(await choices(admin, orgId)) }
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

/**
 * PATCH { softWash: { templateId?, subId?, weekdays?, maxPerDay?, priceCents?, terms? }, moveFromPrevious? } (null / '' clears an id or the terms).
 * A sub set: upcoming soft wash visits on no crew go to it; `moveFromPrevious: true` also moves the previous sub's upcoming ones.
 * Answers `assigned` (how many moved) or `assignFailed: true` (the setting is saved, the move was not: the card warns).
 */
export async function PATCH(request: Request) {
  const o = await owner(request)
  if ('error' in o) return o.error
  const body = (await request.json().catch(() => null)) as unknown
  const parsed = parseSoftWashPatch(body)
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
  if (typeof parsed.set.templateId === 'string') {
    let used: boolean
    try {
      used = await templateUsedElsewhere(o.admin, o.orgId, parsed.set.templateId)
    } catch {
      return NextResponse.json({ error: 'Could not check that plan type. Try again.' }, { status: 503 })
    }
    if (used) return NextResponse.json({ error: 'That plan type is already on other quotes or plans. Make a new plan type just for the door soft wash.' }, { status: 409 })
  }
  const moveFromPrevious = (body as { moveFromPrevious?: unknown } | null)?.moveFromPrevious === true
  // The sub before this save (only needed when the owner asked to move its upcoming washes too).
  let previousSub: string | null = null
  if (typeof parsed.set.subId === 'string' && moveFromPrevious) {
    const { data: before, error: bErr } = await o.admin.from('orgs').select('settings').eq('id', o.orgId).maybeSingle()
    if (bErr) return NextResponse.json({ error: 'Could not read the current sub. Try again.' }, { status: 503 })
    previousSub = readSoftWashSettings((before as { settings?: unknown } | null)?.settings).subId
  }
  const { error } = await mergeOrgSettings(o.admin, o.orgId, parsed.set, { path: [SOFT_WASH_SETTINGS_KEY], remove: parsed.remove })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  // A sub picked (first time or a change): upcoming soft wash visits on no crew go to them now, and the previous sub's when asked.
  // The setting stands even if this fails; the answer then says so (assignFailed) so the card never says just "Saved".
  let assigned: number | null = null
  let assignFailed = false
  if (typeof parsed.set.subId === 'string') {
    try {
      assigned = await moveUpcomingSoftWashVisits(o.admin, o.orgId, parsed.set.subId, o.userId, null)
      if (previousSub && previousSub !== parsed.set.subId) assigned += await moveUpcomingSoftWashVisits(o.admin, o.orgId, parsed.set.subId, o.userId, previousSub)
    } catch (e) {
      console.error('soft wash: assigning upcoming visits failed', e)
      assigned = null
      assignFailed = true
    }
  }
  try {
    return NextResponse.json({ ok: true, assigned, assignFailed, ...(await view(o.admin, o.orgId)) })
  } catch {
    return NextResponse.json({ ok: true, assigned, assignFailed })
  }
}
