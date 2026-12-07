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
 * An `applying` row with NO later row for the same change means the request died part-way: check `orgs.settings.profile` of that
 * company for what really happened (every step is idempotent, so running the switch again finishes it). The `applying` row's
 * `detail` keeps the company's stored feature switches and stored profile as they were, so "use this profile's switches"
 * (which forgets the company's own switches) can be undone by hand.
 * Preview and apply are tied by a fingerprint (`fingerprintOf`): apply refuses when the company changed since the preview.
 */
import { createHash } from 'crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { isPlatformOrgId } from '@/lib/company-host'
import { isIndustryProfileId, type IndustryProfileId } from '@/lib/industry-profiles'
import { applyIndustryProfile, loadProfileSwitchInputs, planProfileSwitch, type ProfileSwitchPlan } from '@/lib/org-profile-server'

export type ProfileChangeResult = { ok: true; plan: ProfileSwitchPlan; fingerprint: string; warning?: string } | { ok: false; status: number; error: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** What the preview was built from: the plan, plus the company's stored switches and profile (the plan alone hides own switches that don't change anything). */
export function fingerprintOf(settings: { features: unknown; profile?: unknown }, plan: ProfileSwitchPlan): string {
  return createHash('sha256').update(JSON.stringify({ f: settings.features ?? {}, p: settings.profile ?? null, plan })).digest('hex')
}

/** null = no such company. `original` = the original company (server-only `orgs.original_brand` flag). */
async function findCompany(admin: SupabaseClient, orgId: string): Promise<{ original: boolean } | null> {
  if (isPlatformOrgId(orgId)) return null // the platform org is no company
  // org-scope-ok: cross-company on purpose — the platform owner's own screen (callers are platform staff only); looks one company up by id
  const { data, error } = await admin.from('orgs').select('id, original_brand').eq('id', orgId).maybeSingle()
  if (error) throw new Error(`profile: ${error.message}`)
  return data ? { original: (data as { original_brand?: unknown }).original_brand === true } : null
}

const ORIGINAL_REFUSAL = 'The original company stays on Roofing. Change it by hand in the database if that is really intended.' // roofing-ok: platform-staff-only message about the original (roofing) company

/** What switching `orgId` to `to` would change. Reads only. */
export async function previewCompanyProfile(admin: SupabaseClient, orgId: unknown, to: unknown, resetFeatures: boolean): Promise<ProfileChangeResult> {
  if (typeof orgId !== 'string' || !UUID.test(orgId)) return { ok: false, status: 400, error: 'orgId is required' }
  if (!isIndustryProfileId(to)) return { ok: false, status: 400, error: 'Unknown profile' }
  try {
    const company = await findCompany(admin, orgId)
    if (!company) return { ok: false, status: 404, error: 'No such company' }
    if (company.original && to !== 'roofing') return { ok: false, status: 409, error: ORIGINAL_REFUSAL }
    const { settings, trades } = await loadProfileSwitchInputs(admin, orgId)
    const plan = planProfileSwitch(settings, trades, to, { resetFeatures })
    return { ok: true, plan, fingerprint: fingerprintOf(settings, plan) }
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

export type ProfileChange = { orgId: unknown; staffUserId: string; profile: unknown; resetFeatures: unknown; fingerprint: unknown }

/** Switch one company's profile. Logged before it runs (fail closed) and again with the outcome. */
export async function setCompanyProfile(admin: SupabaseClient, c: ProfileChange): Promise<ProfileChangeResult> {
  if (typeof c.orgId !== 'string' || !UUID.test(c.orgId)) return { ok: false, status: 400, error: 'orgId is required' }
  if (typeof c.fingerprint !== 'string' || !c.fingerprint) return { ok: false, status: 400, error: 'Preview first' }
  if (!isIndustryProfileId(c.profile)) return { ok: false, status: 400, error: 'Choose a profile' }
  if (c.resetFeatures !== undefined && typeof c.resetFeatures !== 'boolean') return { ok: false, status: 400, error: 'resetFeatures must be true or false' }
  const orgId = c.orgId
  const to: IndustryProfileId = c.profile
  const resetFeatures = c.resetFeatures === true
  try {
    const company = await findCompany(admin, orgId)
    if (!company) return { ok: false, status: 404, error: 'No such company' }
    if (company.original && to !== 'roofing') return { ok: false, status: 409, error: ORIGINAL_REFUSAL }
    const { settings, trades } = await loadProfileSwitchInputs(admin, orgId)
    const before = planProfileSwitch(settings, trades, to, { resetFeatures })
    if (fingerprintOf(settings, before) !== c.fingerprint) return { ok: false, status: 409, error: 'Changed since preview — preview again' }
    // The id as stored (an unknown stored id is kept as written, so the trail shows what was really there).
    const from = before.from.unknownStoredId ?? before.from.id
    const base = { org_id: orgId, staff_user_id: c.staffUserId, from_profile: from, to_profile: to, reset_features: resetFeatures }
    if (!(await writeLog(admin, { ...base, outcome: 'applying', detail: { stored_features: settings.features ?? {}, stored_profile: settings.profile ?? null } }))) return { ok: false, status: 500, error: 'Could not log the change, so nothing was changed' }
    try {
      // userId null: trades added by the switch are not attributed to a person of another company; the log row names the staff member.
      const { plan } = await applyIndustryProfile(admin, orgId, null, to, { resetFeatures })
      const logged = await writeLog(admin, { ...base, outcome: 'applied' })
      if (!logged) console.error('[profile] switch applied but the outcome row was not written', { orgId, to })
      return { ok: true, plan, fingerprint: fingerprintOf(settings, before), ...(logged ? {} : { warning: 'The change was made, but its final log row could not be written.' }) }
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
