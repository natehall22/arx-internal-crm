import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { isOrgFeatureOn, orgFeatureOffResponse } from '@/lib/org-features-server'
import { isSisuAdminRole } from '@/lib/sisu-admin-access'
import { createServiceClient } from '@/lib/supabase/service'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { listHeatWins, setHeatWinHandedOut } from '@/lib/sisu-handout'
import { cleanHeatInput, heatDay, heatMetricsFor, heatRewardTypesFor, HEAT_EXTRAS_NOT_READY, mayPutMoneyOnHeat, type HeatOptionsContext } from '@/lib/sisu-heat-input'
import { heatExtrasReady } from '@/lib/sisu-heat-prize'

export const dynamic = 'force-dynamic'

/** canSetMoney: only owners / admins may mark a heat win handed out, and may put money (cash or gift card) on a heat (owner, 2026-12-16). Not PAYROLL_ADMIN_ROLES (that includes operations). */
type AdminContext = { userId: string; orgId: string; role: string; canSetMoney: boolean }

/**
 * Resolves the caller once — identity, active check, role and org in a single pass.
 * Replaces a local cookie parser + anon auth client that re-hit Supabase auth twice
 * per request and never checked `users.active`.
 */
async function requireIncentivesAdmin(): Promise<AdminContext | NextResponse> {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!isSisuAdminRole(profile.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!profile.org_id) {
    return NextResponse.json({ error: 'No org found' }, { status: 400 })
  }
  return { userId: profile.id, orgId: profile.org_id, role: profile.role, canSetMoney: mayPutMoneyOnHeat(profile) }
}

/** What this company may pick on a heat now: soft wash sales (switch on) and the prize reward, once migration 202612210100 is in. */
async function heatOptionsContext(admin: ReturnType<typeof createServiceClient>, orgId: string): Promise<HeatOptionsContext> {
  const [softWash, extrasReady, payroll] = await Promise.all([isOrgFeatureOn(orgId, 'softWash'), heatExtrasReady(admin, orgId), isOrgFeatureOn(orgId, 'payroll')])
  return { softWash, extrasReady, payrollOff: !payroll }
}

/** The DB refused a heat value (an enum the migration adds): a plain sentence, never the raw database error. */
function heatSaveError(error: { code?: string; message: string }): NextResponse {
  if (error.code === '22P02') return NextResponse.json({ error: HEAT_EXTRAS_NOT_READY }, { status: 409 })
  return NextResponse.json({ error: error.message }, { status: 500 })
}

/** Sisu incentives switched off (Settings → Features): heats/badges/hand-out reads and every write are refused. */
async function incentivesOffResponse(orgId: string): Promise<NextResponse | null> {
  return orgFeatureOffResponse(orgId, 'incentives')
}

// ─── GET /api/admin/incentives ────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const authResult = await requireIncentivesAdmin()
  if (authResult instanceof NextResponse) return authResult

  const { searchParams } = new URL(req.url)
  const resource = searchParams.get('resource')

  const admin = createServiceClient()
  const orgId = authResult.orgId

  // Incentives off: only the active-user list stays (Setter Ramp — pay — uses it to pick who to enroll).
  if (!(await isOrgFeatureOn(orgId, 'incentives'))) {
    if (resource) return (await incentivesOffResponse(orgId))!
    const { data: users, error } = await admin.from('users').select('id, full_name, role').eq('org_id', orgId).eq('active', true).order('full_name')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ heats: [], badges: [], users: users ?? [] })
  }

  // Cycles are gone; a screen left open from before still asks for this.
  if (resource === 'payout_queue') return NextResponse.json({ error: 'The payout queue moved to "Prizes to hand out". Refresh the page.' }, { status: 410 })

  // Heat wins still owed by hand (or, with view=handed_out, the history).
  if (resource === 'prizes') {
    try {
      return NextResponse.json({ wins: await listHeatWins(admin, orgId, searchParams.get('view') === 'handed_out'), canMark: authResult.canSetMoney })
    } catch (e) {
      console.error('[sisu] prizes to hand out not read:', e)
      return NextResponse.json({ error: 'Could not load the prizes. Try again.' }, { status: 500 })
    }
  }

  // default: load all lists

  const [spiffsRes, badgesRes, usersRes, options] = await Promise.all([
    admin.from('spiff_programs').select('*').eq('org_id', orgId).order('created_at', { ascending: false }),
    admin.from('incentive_badges').select('*').eq('org_id', orgId).order('sort_order'),
    admin.from('users').select('id, full_name, role').eq('org_id', orgId).eq('active', true).order('full_name'),
    heatOptionsContext(admin, orgId),
  ])
  // Prize store items to pick a heat prize from (names only; a failed read just means "type the prize").
  const storeRes = options.extrasReady ? await admin.from('sisu_store_items').select('id, name').eq('org_id', orgId).eq('active', true).order('name') : { data: [] }

  const firstError = spiffsRes.error ?? badgesRes.error ?? usersRes.error
  if (firstError) return NextResponse.json({ error: firstError.message }, { status: 500 })

  // Heat dates are calendar days in the company's zone: the edit form shows these, never a UTC slice of the instant.
  const zone = await loadOrgTimeZone(admin, orgId)
  const heats = ((spiffsRes.data ?? []) as Array<Record<string, unknown>>).map((h) => ({
    ...h,
    starts_on: typeof h.starts_at === 'string' ? heatDay(h.starts_at, zone) : null,
    ends_on: typeof h.ends_at === 'string' ? heatDay(h.ends_at, zone) : null,
  }))

  return NextResponse.json({
    heats,
    // What this person may set (the form hides what the route would refuse).
    heatOptions: {
      metrics: heatMetricsFor(options),
      rewardTypes: heatRewardTypesFor({ canSetMoney: authResult.canSetMoney, extrasReady: options.extrasReady, payrollOff: options.payrollOff }),
      canSetMoneyReward: authResult.canSetMoney,
      prizeItems: ((storeRes.data ?? []) as Array<{ id: string; name: string }>).map((i) => ({ id: i.id, name: i.name })),
    },
    badges: badgesRes.data ?? [],
    users: usersRes.data ?? [],
  })
}

// ─── POST /api/admin/incentives ───────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const authResult = await requireIncentivesAdmin()
  if (authResult instanceof NextResponse) return authResult
  const featureOff = await incentivesOffResponse(authResult.orgId)
  if (featureOff) return featureOff

  const admin = createServiceClient()

  const body = await req.json()
  const { resource, ...rest } = body
  const orgId = authResult.orgId

  if (resource === 'heat_program') {
    // ONE validator (lib/sisu-heat-input.ts): metric allowlist, company-zone days, threshold, status, roles, and only
    // owners / admins may put money on a heat.
    const cleaned = cleanHeatInput(rest, {
      mode: 'create',
      canSetMoney: authResult.canSetMoney,
      timeZone: await loadOrgTimeZone(admin, orgId),
      options: await heatOptionsContext(admin, orgId),
    })
    if (!cleaned.ok) return NextResponse.json({ error: cleaned.error }, { status: cleaned.status })
    const { data, error } = await admin
      .from('spiff_programs')
      .insert({ ...cleaned.row, org_id: orgId, created_by: authResult.userId })
      .select()
      .single()
    if (error) return heatSaveError(error)
    return NextResponse.json({ spiff: data })
  }

  if (resource === 'incentive_badge') {
    const allowed = ['name','description','icon_key','color_hex','criteria_type','criteria_value','is_active','sort_order','image_url']
    const insertData = Object.fromEntries(Object.entries(rest).filter(([k]) => allowed.includes(k)))
    const { data, error } = await admin
      .from('incentive_badges')
      .insert({ ...insertData, org_id: orgId })
      .select()
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ badge: data })
  }

  if (resource === 'user_badge') {
    const allowed = ['user_id','badge_id','note','awarded_at']
    // Who gave it is the signed-in person, never a value from the request.
    const insertData: Record<string, unknown> = { ...Object.fromEntries(Object.entries(rest).filter(([k]) => allowed.includes(k))), awarded_by: authResult.userId }

    // Verify the target user belongs to this org — prevents awarding badges to users in other orgs
    if (typeof insertData.user_id === 'string') {
      const { data: targetUser } = await admin
        .from('users')
        .select('id')
        .eq('id', insertData.user_id)
        .eq('org_id', orgId)
        .maybeSingle()
      if (!targetUser) return NextResponse.json({ error: 'User not found in your organization' }, { status: 404 })
    }

    // Verify the badge belongs to this org — prevents awarding foreign-org badges
    if (typeof insertData.badge_id === 'string') {
      const { data: targetBadge } = await admin
        .from('incentive_badges')
        .select('id')
        .eq('id', insertData.badge_id)
        .eq('org_id', orgId)
        .maybeSingle()
      if (!targetBadge) return NextResponse.json({ error: 'Badge not found in your organization' }, { status: 404 })
    }

    const { data, error } = await admin
      .from('user_badges')
      .insert({ ...insertData, org_id: orgId })
      .select()
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ user_badge: data })
  }

  return NextResponse.json({ error: 'Unknown resource' }, { status: 400 })
}

// ─── PATCH /api/admin/incentives ──────────────────────────────────────────────

export async function PATCH(req: NextRequest) {
  const authResult = await requireIncentivesAdmin()
  if (authResult instanceof NextResponse) return authResult
  const featureOff = await incentivesOffResponse(authResult.orgId)
  if (featureOff) return featureOff

  const admin = createServiceClient()
  // org_id scopes every update query below to prevent cross-org modification
  const orgId = authResult.orgId

  const body = await req.json()
  const { resource, id, ...rest } = body

  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

  if (resource === 'heat_program') {
    // The stored heat (this company's) decides what a partial edit results in: a one-sided date change or a new reward
    // is checked against the whole heat, and an edit that leaves money on it needs a payroll admin.
    const { data: existing, error: loadError } = await admin
      .from('spiff_programs')
      .select('trigger_metric, reward_type, reward_amount, reward_note, starts_at, ends_at')
      .eq('id', id)
      .eq('org_id', orgId)
      .maybeSingle()
    if (loadError) return NextResponse.json({ error: loadError.message }, { status: 500 })
    if (!existing) return NextResponse.json({ error: 'Heat not found' }, { status: 404 })
    const cleaned = cleanHeatInput(rest, {
      mode: 'patch',
      existing: { ...existing, reward_amount: existing.reward_amount != null ? Number(existing.reward_amount) : null },
      canSetMoney: authResult.canSetMoney,
      timeZone: await loadOrgTimeZone(admin, orgId),
      options: await heatOptionsContext(admin, orgId),
    })
    if (!cleaned.ok) return NextResponse.json({ error: cleaned.error }, { status: cleaned.status })
    const { data, error } = await admin
      .from('spiff_programs')
      .update(cleaned.row)
      .eq('id', id)
      .eq('org_id', orgId) // prevent cross-org modification
      .select()
      .single()
    if (error) return heatSaveError(error)
    return NextResponse.json({ spiff: data })
  }

  if (resource === 'heat_win') {
    if (!authResult.canSetMoney) return NextResponse.json({ error: 'Only an owner or admin marks prizes handed out.' }, { status: 403 })
    if (typeof rest.handed_out !== 'boolean') return NextResponse.json({ error: 'handed_out must be true or false' }, { status: 400 })
    if (!rest.handed_out && !(typeof rest.paid_at === 'string' && rest.paid_at)) return NextResponse.json({ error: 'paid_at of the hand-out to undo is required' }, { status: 400 })
    const done = await setHeatWinHandedOut(admin, orgId, authResult.userId, String(id), rest.handed_out ? null : rest.paid_at)
    return done.ok ? NextResponse.json({ ok: true, paid_at: done.paid_at }) : NextResponse.json({ error: done.error }, { status: done.status })
  }

  if (resource === 'incentive_badge') {
    const allowed = ['name','description','icon_key','color_hex','criteria_type','criteria_value','is_active','sort_order','image_url']
    const updateData = Object.fromEntries(Object.entries(rest).filter(([k]) => allowed.includes(k)))
    const { data, error } = await admin
      .from('incentive_badges')
      .update(updateData)
      .eq('id', id)
      .eq('org_id', orgId) // prevent cross-org modification
      .select()
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ badge: data })
  }

  return NextResponse.json({ error: 'Unknown resource' }, { status: 400 })
}
