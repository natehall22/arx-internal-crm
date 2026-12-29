/**
 * Plans (server only) — the platform owner decides which modules a company may use (lib/org-features.ts, `orgs.plan_entitlements`).
 * Managing plans is the platform's own job: it needs platform-staff identity (`requirePlatformStaffApi`) but NOT a support
 * grant, and it opens none of the company's data (only its name, profile and module list are shown). The one writer is
 * SQL `set_plan_entitlement` (migration 202611270010): it changes the key and appends the `plan_entitlement_log` row in one
 * transaction, so there is no change without a log row. Service role only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { AI_TRAINING_DEFAULT, listAiTraining } from '@/lib/ai/training'
import { INDUSTRY_PROFILES, storedProfileId, type IndustryProfileId } from '@/lib/industry-profiles'
import { mergeOrgSettings } from '@/lib/org-settings'
import { isPlanId, keptOff, planChanges, type PlanChanges } from '@/lib/plan-presets'
import { featureHadBefore, featurePlatformOnly, isOrgFeature, ORG_FEATURE_KEYS, resolveOrgEntitlements, type OrgFeature, type OrgFeatures } from '@/lib/org-features'

export type PlanCompany = { orgId: string; name: string; profileId: IndustryProfileId; profileLabel: string; entitlements: OrgFeatures; /** The company's own saved switches (Settings, Features). */ switches: Record<string, unknown>; unrestricted: boolean; aiTraining: boolean }

/** Every company with its plan (NULL plan = unrestricted: every module allowed). Platform staff only. */
export async function listPlanCompanies(admin: SupabaseClient): Promise<PlanCompany[]> {
  // org-scope-ok: cross-company on purpose — the platform owner's own plan screen (callers are platform staff only)
  const { data, error } = await admin.from('orgs').select('id, name, plan:plan_entitlements, profile:settings->profile, features:settings->features')
  if (error) throw new Error(`plans: ${error.message}`)
  const training = await listAiTraining(admin)
  return ((data as Array<{ id: string; name: string | null; plan: unknown; profile: unknown; features?: Record<string, unknown> | null }> | null) ?? [])
    .map((o) => ({
      orgId: o.id,
      name: o.name || 'Company',
      profileId: storedProfileId({ profile: o.profile }),
      profileLabel: INDUSTRY_PROFILES[storedProfileId({ profile: o.profile })].label,
      entitlements: resolveOrgEntitlements(o.plan),
      switches: o.features ?? {},
      unrestricted: o.plan === null || o.plan === undefined,
      aiTraining: training.get(o.id) ?? AI_TRAINING_DEFAULT,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export type PlanChange = { orgId: string; staffUserId: string; feature: unknown; entitled: unknown }

/** One toggle. Validates the key and value, then calls the atomic SQL function. Returns the company's new full plan. */
export async function setPlanEntitlement(admin: SupabaseClient, c: PlanChange): Promise<{ ok: true; entitlements: OrgFeatures } | { ok: false; status: number; error: string }> {
  if (!isOrgFeature(c.feature)) return { ok: false, status: 400, error: 'Unknown module' }
  if (typeof c.entitled !== 'boolean') return { ok: false, status: 400, error: 'entitled must be true or false' }
  const feature: OrgFeature = c.feature
  // A NULL plan becomes this map on its first change: every module allowed, except the platform-only ones (off until the platform owner turns them on).
  const base = Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, !featurePlatformOnly(k)]))
  const write = (entitled: boolean) => admin.rpc('set_plan_entitlement', { p_org: c.orgId, p_staff: c.staffUserId, p_feature: feature, p_entitled: entitled, p_base: base })
  // A part every older company has without its plan naming it (`hadBefore`): the SQL logs a missing key as "was off". Write the yes
  // down first, so taking it away is logged as what it is: on, then off.
  if (!c.entitled && featureHadBefore(feature)) {
    // org-scope-ok: the platform owner's own plan screen (callers are platform staff only); one company, by its id
    const { data: org, error: readError } = await admin.from('orgs').select('plan:plan_entitlements').eq('id', c.orgId).maybeSingle()
    if (readError) {
      console.error('[plans] plan not readable', readError)
      return { ok: false, status: 500, error: 'Could not save the plan change' }
    }
    const plan = (org as { plan?: unknown } | null)?.plan
    if (plan && typeof plan === 'object' && !(feature in plan) && resolveOrgEntitlements(plan)[feature]) {
      const { error: firstError } = await write(true)
      if (firstError) {
        console.error('[plans] set_plan_entitlement failed', firstError)
        return { ok: false, status: 500, error: 'Could not save the plan change' }
      }
    }
  }
  const { data, error } = await write(c.entitled)
  if (error) {
    if (error.code === 'P0002') return { ok: false, status: 404, error: 'No such company' }
    console.error('[plans] set_plan_entitlement failed', error)
    return { ok: false, status: 500, error: 'Could not save the plan change' }
  }
  return { ok: true, entitlements: resolveOrgEntitlements(data) }
}

export type PlanPresetChange = { orgId: string; staffUserId: string; plan: unknown; doorToDoor: unknown; /** The preview the person agreed to. */ preview: unknown }
type PresetResult = { ok: true; entitlements: OrgFeatures; switches: Record<string, unknown>; changed: PlanChanges } | { ok: false; status: number; error: string; entitlements?: OrgFeatures; switches?: Record<string, unknown> }

const sameList = (a: unknown, b: readonly string[]) => Array.isArray(a) && a.length === b.length && b.every((k) => a.includes(k))

/**
 * Put a company on a plan (lib/plan-presets.ts): fills in the same entitlements, one logged change per module through the one writer
 * above. Refused (409) when what would change is no longer what the person was shown. What is added goes first, so a save that stops
 * half way leaves the company with more, never less; saving again finishes it.
 */
export async function applyPlanPreset(admin: SupabaseClient, c: PlanPresetChange): Promise<PresetResult> {
  if (!isPlanId(c.plan) || typeof c.doorToDoor !== 'boolean') return { ok: false, status: 400, error: 'Choose a plan' }
  // org-scope-ok: the platform owner's own plan screen (callers are platform staff only); one company, by its id
  const { data, error } = await admin.from('orgs').select('id, plan:plan_entitlements, profile:settings->profile, features:settings->features').eq('id', c.orgId).maybeSingle()
  if (error) {
    console.error('[plans] company not readable', error)
    return { ok: false, status: 500, error: 'Could not read this company’s plan' }
  }
  if (!data) return { ok: false, status: 404, error: 'No such company' }
  const row = data as { plan: unknown; profile: unknown; features?: Record<string, unknown> | null }
  let switches = row.features ?? {}
  let now = resolveOrgEntitlements(row.plan)
  const changes = planChanges(now, { plan: c.plan, doorToDoor: c.doorToDoor }, storedProfileId({ profile: row.profile }))
  // Growth ALLOWS Project tools, the funding plan and trade bills; it never switches one on. One that would come on is written down as off first.
  const off = keptOff({ profile: storedProfileId({ profile: row.profile }), features: switches }, now, { plan: c.plan, doorToDoor: c.doorToDoor })
  const seen = (c.preview ?? {}) as { add?: unknown; remove?: unknown; keptOff?: unknown }
  if (!sameList(seen.add, changes.add) || !sameList(seen.remove, changes.remove) || !sameList(seen.keptOff ?? [], off)) return { ok: false, status: 409, error: 'This company’s plan changed since you opened it. Check the list again.', entitlements: now, switches }
  const steps: Array<[OrgFeature, boolean]> = [...changes.add.map((k) => [k, true] as [OrgFeature, boolean]), ...changes.remove.map((k) => [k, false] as [OrgFeature, boolean])]
  // A company with no plan saved yet that already has everything on this one: write it down, so it has a plan from now on.
  if (steps.length === 0 && (row.plan === null || row.plan === undefined)) steps.push(['quoteApproval', true])
  if (off.length > 0) {
    const stop = (what: string, e: unknown) => {
      console.error('[plans]', what, c.orgId, e)
      return { ok: false as const, status: 500, error: 'Could not save the plan. Nothing changed. Try again.', entitlements: now, switches }
    }
    // Written in the plan's own log first (no change without a log row). `kept_off` = what the plan allows did not move here; the company's switch was set to off.
    const { error: logError } = await admin.from('plan_entitlement_log').insert(off.map((k) => ({ org_id: c.orgId, staff_user_id: c.staffUserId, feature: k, was_entitled: now[k], entitled: now[k], source: 'kept_off' })))
    if (logError) return stop('switches kept off, not logged', logError)
    const set = Object.fromEntries(off.map((k) => [k, false]))
    const { error: offError } = await mergeOrgSettings(admin, c.orgId, set, { path: ['features'] })
    if (offError) return stop('switches not kept off', offError)
    switches = { ...switches, ...set }
  }
  for (const [feature, entitled] of steps) {
    const r = await setPlanEntitlement(admin, { orgId: c.orgId, staffUserId: c.staffUserId, feature, entitled })
    if (!r.ok) return { ...r, error: 'Only part of the plan was saved. Check the list and save again.', entitlements: now, switches }
    now = r.entitlements
  }
  return { ok: true, entitlements: now, switches, changed: changes }
}
