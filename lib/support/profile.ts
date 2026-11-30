/**
 * A company's industry profile is chosen by the platform (Nathan, 2026-11-30), never by the company: platform staff switch it on
 * /support -> Plans. Needs platform-staff identity (`requirePlatformStaffApi`), NOT a support grant, and opens none of the
 * company's data. Server only (service role).
 *
 * This file adds NO writer: the switch itself is `applyIndustryProfile` (lib/org-profile-server.ts: trades add-only, optional
 * "use this profile's switches", profile key last) and the preview is `planProfileSwitch`. Here is only the platform door
 * around them and the audit trail (`industry_profile_log`, migration 202612010110, append-only):
 *   1. a row `applying` is written FIRST — if it cannot be written, nothing is changed;
 *   2. the switch runs;
 *   3. a second row says `applied` or `failed`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isIndustryProfileId, type IndustryProfileId } from '@/lib/industry-profiles'
import { applyIndustryProfile, loadProfileSwitchInputs, planProfileSwitch, type ProfileSwitchPlan } from '@/lib/org-profile-server'

export type ProfileChangeResult = { ok: true; plan: ProfileSwitchPlan } | { ok: false; status: number; error: string }

async function companyExists(admin: SupabaseClient, orgId: string): Promise<boolean> {
  // org-scope-ok: cross-company on purpose — the platform owner's own screen (callers are platform staff only); looks one company up by id
  const { data, error } = await admin.from('orgs').select('id').eq('id', orgId).maybeSingle()
  if (error) throw new Error(`profile: ${error.message}`)
  return !!data
}

/** What switching `orgId` to `to` would change. Reads only. */
export async function previewCompanyProfile(admin: SupabaseClient, orgId: unknown, to: unknown, resetFeatures: boolean): Promise<ProfileChangeResult> {
  if (typeof orgId !== 'string' || !orgId) return { ok: false, status: 400, error: 'orgId is required' }
  if (!isIndustryProfileId(to)) return { ok: false, status: 400, error: 'Unknown profile' }
  try {
    if (!(await companyExists(admin, orgId))) return { ok: false, status: 404, error: 'No such company' }
    const { settings, trades } = await loadProfileSwitchInputs(admin, orgId)
    return { ok: true, plan: planProfileSwitch(settings, trades, to, { resetFeatures }) }
  } catch (e) {
    console.error('[profile] preview failed', e)
    return { ok: false, status: 500, error: 'Could not load what would change' }
  }
}

type LogRow = { org_id: string; staff_user_id: string; from_profile: string; to_profile: string; reset_features: boolean; outcome: 'applying' | 'applied' | 'failed'; detail?: Record<string, unknown> }

async function writeLog(admin: SupabaseClient, row: LogRow): Promise<boolean> {
  // An insert (org_id is named in the row): the log is append-only and keyed by the company the change is for.
  const { error } = await admin.from('industry_profile_log').insert({ detail: {}, ...row })
  if (error) console.error('[profile] log write failed', error.message)
  return !error
}

export type ProfileChange = { orgId: unknown; staffUserId: string; profile: unknown; resetFeatures: unknown }

/** Switch one company's profile. Logged before it runs (fail closed) and again with the outcome. */
export async function setCompanyProfile(admin: SupabaseClient, c: ProfileChange): Promise<ProfileChangeResult> {
  if (typeof c.orgId !== 'string' || !c.orgId) return { ok: false, status: 400, error: 'orgId is required' }
  if (!isIndustryProfileId(c.profile)) return { ok: false, status: 400, error: 'Choose a profile' }
  if (c.resetFeatures !== undefined && typeof c.resetFeatures !== 'boolean') return { ok: false, status: 400, error: 'resetFeatures must be true or false' }
  const orgId = c.orgId
  const to: IndustryProfileId = c.profile
  const resetFeatures = c.resetFeatures === true
  try {
    if (!(await companyExists(admin, orgId))) return { ok: false, status: 404, error: 'No such company' }
    const { settings, trades } = await loadProfileSwitchInputs(admin, orgId)
    const before = planProfileSwitch(settings, trades, to, { resetFeatures })
    // The id as stored (an unknown stored id is kept as written, so the trail shows what was really there).
    const from = before.from.unknownStoredId ?? before.from.id
    const base = { org_id: orgId, staff_user_id: c.staffUserId, from_profile: from, to_profile: to, reset_features: resetFeatures }
    if (!(await writeLog(admin, { ...base, outcome: 'applying' }))) return { ok: false, status: 500, error: 'Could not log the change, so nothing was changed' }
    try {
      // userId null: trades added by the switch are not attributed to a person of another company; the log row names the staff member.
      const { plan } = await applyIndustryProfile(admin, orgId, null, to, { resetFeatures })
      await writeLog(admin, { ...base, outcome: 'applied' })
      return { ok: true, plan }
    } catch (e) {
      console.error('[profile] switch failed', e)
      await writeLog(admin, { ...base, outcome: 'failed', detail: { error: e instanceof Error ? e.message : 'unknown' } })
      return { ok: false, status: 500, error: 'Could not switch the profile. Nothing was deleted; run it again to finish.' }
    }
  } catch (e) {
    console.error('[profile] load failed', e)
    return { ok: false, status: 500, error: 'Could not load the company' }
  }
}
