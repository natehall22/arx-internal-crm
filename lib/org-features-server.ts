/**
 * Server-side gates for per-company feature switches. Reads ONLY through `loadOrgFeatures` (lib/org-features.ts).
 * - Pages / layouts: `requireOrgFeaturePage(orgId, feature)` → notFound() when the feature is off.
 * - API routes: `orgFeatureOffResponse(orgId, feature)` → a 403 NextResponse when off, else null.
 * - Crons that loop over many orgs: `orgFeatureChecker(feature)` → a memoized `(orgId) => Promise<boolean>`.
 */
import { perRequest } from '@/lib/per-request'
import { notFound } from 'next/navigation'
import { NextResponse } from 'next/server'

import { loadOrgFeaturesAndProfile, ORG_FEATURE_DEFS, resolveOrgFeatures, type OrgFeature, type OrgFeatures } from '@/lib/org-features'
import { DEMO_LOCKED_FEATURES, isDemoOrg } from '@/lib/demo-org'
import { noteFailedRead, watchReads } from '@/lib/read-watch'
import { createServiceClient } from '@/lib/supabase/service'


/** One read per org per server render (layout + page share it): the features and the stored profile id (null = unreadable). */
export const getOrgFeatureState = perRequest(async (orgId: string | null | undefined): Promise<{ features: OrgFeatures; profileId: string | null; failed?: boolean }> => {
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

/** One read per org per server render (layout + page share it). */
export async function getOrgFeatures(orgId: string | null | undefined): Promise<OrgFeatures> {
  const state = await getOrgFeatureState(orgId)
  // Modules read as off because the company could not be read: whoever is checking a list must not take that as "nothing there".
  if (state.failed) noteFailedRead()
  return state.features
}

export async function isOrgFeatureOn(orgId: string | null | undefined, feature: OrgFeature): Promise<boolean> {
  return (await getOrgFeatures(orgId))[feature]
}

/** Server pages: 404 when the company has this feature turned off. */
export async function requireOrgFeaturePage(orgId: string | null | undefined, feature: OrgFeature): Promise<void> {
  if (!(await isOrgFeatureOn(orgId, feature))) notFound()
}

/** API routes: a 403 response when the company has this feature turned off, else null. */
export async function orgFeatureOffResponse(orgId: string | null | undefined, feature: OrgFeature): Promise<NextResponse | null> {
  if (await isOrgFeatureOn(orgId, feature)) return null
  return NextResponse.json({ error: `${ORG_FEATURE_DEFS[feature].label} is turned off for this company`, code: 'feature_off' }, { status: 403 })
}

/**
 * For crons / batch jobs that walk rows from many orgs: one read per org for the life of the checker (React's
 * per-request cache does not apply outside a render).
 */
export function orgFeatureChecker(feature: OrgFeature): (orgId: string | null | undefined) => Promise<boolean> {
  const byOrg = new Map<string, Promise<boolean>>()
  return (orgId) => {
    const key = orgId ?? ''
    let hit = byOrg.get(key)
    if (!hit) {
      hit = isOrgFeatureOn(orgId, feature)
      byOrg.set(key, hit)
    }
    return hit
  }
}
