/**
 * Server-side gates for per-company feature switches. Reads ONLY through `loadOrgFeatures` (lib/org-features.ts).
 * - Pages / layouts: `requireOrgFeaturePage(orgId, feature)` → not in the plan: the "Not in your plan" page; switched off by the company: 404.
 * - API routes: `orgFeatureOffResponse(orgId, feature)` → a 403 NextResponse when off, else null.
 * - Crons that loop over many orgs: `orgFeatureChecker(feature)` → a memoized `(orgId) => Promise<boolean>`.
 */
import { perRequest } from '@/lib/per-request'
import { notFound, redirect } from 'next/navigation'
import { NextResponse } from 'next/server'

import { loadOrgFeaturesAndProfile, ORG_FEATURE_DEFS, PLAN_UNREAD_MESSAGE, planIncludes, resolveOrgFeatures, type OrgFeature, type OrgFeatures } from '@/lib/org-features'
import { DEMO_LOCKED_FEATURES, isDemoOrg } from '@/lib/demo-org'
import { noteFailedRead, watchReads } from '@/lib/read-watch'
import { createServiceClient } from '@/lib/supabase/service'


/** One read per org per server render (layout + page share it): the features and the stored profile id (null = unreadable). */
export const getOrgFeatureState = perRequest(async (orgId: string | null | undefined): Promise<{ features: OrgFeatures; profileId: string | null; entitled?: OrgFeatures; failed?: boolean }> => {
  let client: ReturnType<typeof createServiceClient>
  try {
    client = createServiceClient()
  } catch (e) {
    console.error('[PLAN] getOrgFeatures: no database client, treating every module as NOT entitled', e)
    return { features: resolveOrgFeatures({}, {}), profileId: null, failed: true }
  }
  const watch = watchReads(client)
  const state = await loadOrgFeaturesAndProfile(watch.client, orgId)
  // A demo company can never have these on, whatever is stored (lib/demo-org.ts).
  if (await isDemoOrg(client, orgId)) for (const k of DEMO_LOCKED_FEATURES) state.features[k] = false
  return { ...state, failed: watch.failed() }
})

/** The state, with a failed read noted: modules read as off because the company could not be read are not "nothing there" to whoever checks a list. */
async function checkedState(orgId: string | null | undefined) {
  const state = await getOrgFeatureState(orgId)
  if (state.failed) noteFailedRead()
  return state
}

/** One read per org per server render (layout + page share it). */
export async function getOrgFeatures(orgId: string | null | undefined): Promise<OrgFeatures> {
  return (await checkedState(orgId)).features
}

export async function isOrgFeatureOn(orgId: string | null | undefined, feature: OrgFeature): Promise<boolean> {
  return (await getOrgFeatures(orgId))[feature]
}

/** The off feature is missing from the company's PLAN (not merely switched off by the owner). Unknown plan = false. */
function notInPlan(state: { entitled?: OrgFeatures }, feature: OrgFeature): boolean {
  return !!state.entitled && !planIncludes(state.entitled, feature)
}

/** Where a page of a feature the plan does not include sends people (app/not-in-plan). */
export const notInPlanHref = (feature: OrgFeature) => `/not-in-plan?part=${feature}`

/** Server pages: the "Not in your plan" page when the plan does not include it, 404 when the company turned it off. */
export async function requireOrgFeaturePage(orgId: string | null | undefined, feature: OrgFeature): Promise<void> {
  const state = await checkedState(orgId) // one read answers both "is it off?" and "could we tell?"
  if (state.features[feature]) return
  // The plan could not be read: that page says "try again", never that the company does not have it.
  if (notInPlan(state, feature) || (orgId && !state.entitled)) redirect(notInPlanHref(feature))
  notFound()
}

/** API routes: a 503 when the plan could not be read; a 403 response when the company has this feature turned off (or its plan does not include it), else null. */
export async function orgFeatureOffResponse(orgId: string | null | undefined, feature: OrgFeature): Promise<NextResponse | null> {
  const state = await checkedState(orgId) // one read answers both "is it off?" and "could we tell?": a second one could succeed and call a blip "turned off"
  if (state.features[feature]) return null
  // Off only because the plan could not be read: a "try again", never "your company does not have it".
  if (orgId && !state.entitled) return NextResponse.json({ error: PLAN_UNREAD_MESSAGE, code: 'plan_unread' }, { status: 503 })
  const { label } = ORG_FEATURE_DEFS[feature]
  const error = notInPlan(state, feature) ? `${label}: not in your company’s plan. Ask your company’s owner.` : `${label} is turned off for this company`
  return NextResponse.json({ error, code: 'feature_off' }, { status: 403 })
}

/**
 * For crons / batch jobs that walk rows from many orgs: one read per org for the life of the checker (React's
 * per-request cache does not apply outside a render). `unread` collects companies skipped only because their plan could not be
 * read: the cron must end with an error for those (`{ status: unread.size ? 500 : 200 }`), never as if there was nothing to do.
 */
export function orgFeatureChecker(feature: OrgFeature, unread?: Set<string>): (orgId: string | null | undefined) => Promise<boolean> {
  const byOrg = new Map<string, Promise<boolean>>()
  const check = async (orgId: string | null | undefined) => {
    const state = await checkedState(orgId) // one read, as above
    if (state.features[feature]) return true
    if (unread && orgId && !state.entitled) unread.add(orgId)
    return false
  }
  return (orgId) => {
    const key = orgId ?? ''
    let hit = byOrg.get(key)
    if (!hit) {
      hit = check(orgId)
      byOrg.set(key, hit)
    }
    return hit
  }
}
