/**
 * Server side of "Required after photos": the company's switches, which of the four tagged photos a work order has, and the one
 * gate the crew phone routes call before a stop / visit is marked done. Reads only; the photos themselves go through the existing
 * upload (lot stop: the trade crew link; visit: the visit photo API).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { AFTER_PHOTOS_SETTINGS_KEY, afterPhotosOn, afterPhotosRefusal, readAfterPhotosSettings } from '@/lib/after-photos'
import { REQUIRED_FINAL_PHOTO_TAGS, missingRequiredPhotoTags } from '@/lib/final-photo-tags'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadOrgProfile } from '@/lib/org-profile'
import { lotLabel } from '@/lib/properties'
import { orgDb } from '@/lib/supabase/org-db'
import { loadStartAwayOn } from '@/lib/start-away-db'

export { loadStartAwayOn }

/** `startAway` = flag job starts away from the lot (location guard). */
export type AfterPhotoRules = { lot: boolean; visits: boolean; startAway: boolean }

/** The owner's checkboxes, else the profile default (ON for lawn & landscape). An unreadable setting is OFF (fails closed to "no new rule"). */
export async function loadAfterPhotoRules(admin: SupabaseClient, orgId: string): Promise<AfterPhotoRules> {
  const startAway = await loadStartAwayOn(admin, orgId)
  try {
    // The photo rules' card lives under service plans: with that module off they can't be changed, so they are off everywhere.
    if (!(await isOrgFeatureOn(orgId, 'servicePlans'))) return { lot: false, visits: false, startAway }
    const { data, error } = await admin.from('orgs').select(`ap:settings->${AFTER_PHOTOS_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
    if (error) throw error
    const s = readAfterPhotosSettings((data as { ap?: unknown } | null)?.ap ?? {})
    const profileId = (await loadOrgProfile(admin, orgId)).id
    return { lot: afterPhotosOn(s.lot, profileId), visits: afterPhotosOn(s.visits, profileId), startAway }
  } catch (e) {
    console.error('[after-photos] setting not readable, treating as off', orgId, e)
    return { lot: false, visits: false, startAway }
  }
}

/** Which of the four required tags each work order (lot stop or visit) already has. Photos already uploaded count. Throws on a read error. */
export async function loadAfterPhotoTags(admin: SupabaseClient, orgId: string, workOrderIds: readonly string[]): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  const ids = Array.from(new Set(workOrderIds))
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200)
    const { data, error } = await orgDb(admin, orgId).from('photos').select('work_order_id, photo_tag').in('work_order_id', chunk).in('photo_tag', [...REQUIRED_FINAL_PHOTO_TAGS]).is('deleted_at', null)
    if (error) throw error
    for (const r of (data ?? []) as Array<{ work_order_id: string | null; photo_tag: string | null }>) {
      if (!r.work_order_id || !r.photo_tag) continue
      const list = (out[r.work_order_id] ??= [])
      if (!list.includes(r.photo_tag)) list.push(r.photo_tag)
    }
  }
  return out
}

export type AfterPhotoGate = { ok: true } | { ok: false; status: number; error: string; missingPhotoTags?: string[] }

/** Pure: the gate's answer from the switch and the tags in. Off = always ok. */
export function afterPhotoGateFor(required: boolean, tags: Iterable<string | null | undefined>): AfterPhotoGate {
  if (!required) return { ok: true }
  const refusal = afterPhotosRefusal(tags)
  return refusal ? { ok: false, status: 409, error: refusal, missingPhotoTags: missingRequiredPhotoTags(tags) } : { ok: true }
}

/** The crew-route gate for ONE work order. A read error refuses (fails closed): never marks done on a guess when the rule is on. */
export async function checkAfterPhotoGate(admin: SupabaseClient, orgId: string, workOrderId: string, required: boolean): Promise<AfterPhotoGate> {
  if (!required) return { ok: true }
  try {
    const tags = (await loadAfterPhotoTags(admin, orgId, [workOrderId]))[workOrderId] ?? []
    return afterPhotoGateFor(true, tags)
  } catch (e) {
    console.error('[after-photos] photo read failed', workOrderId, e)
    return { ok: false, status: 503, error: 'Couldn’t check the photos. Try again in a moment.' }
  }
}

/** Is this job on a builder's lot? The SAME test as the crew page's stop (`lotLabel` of the property: a lot number or a community). Read error = false. */
export async function jobIsOnLot(admin: SupabaseClient, orgId: string, jobId: string): Promise<boolean> {
  try {
    const db = orgDb(admin, orgId)
    const { data: job } = await db.from('production_jobs').select('property_id').eq('id', jobId).maybeSingle()
    const propertyId = (job as { property_id?: string | null } | null)?.property_id
    if (!propertyId) return false
    const { data: prop } = await db.from('properties').select('community, lot').eq('id', propertyId).maybeSingle()
    return lotLabel(prop as { community?: string | null; lot?: string | null } | null) !== null
  } catch {
    return false
  }
}

/** A visit's photos for the upload limit: the extras count against it, the four required angles never do (they always have room), deleted ones are gone. */
export async function countCrewVisitPhotos(admin: SupabaseClient, orgId: string, visitId: string): Promise<{ extras: number; required: number }> {
  const { data, error } = await orgDb(admin, orgId).from('photos').select('photo_tag').eq('work_order_id', visitId).is('deleted_at', null).limit(500)
  if (error) throw error
  const req = new Set<string>(REQUIRED_FINAL_PHOTO_TAGS)
  let required = 0
  let extras = 0
  for (const r of (data ?? []) as Array<{ photo_tag: string | null }>) (r.photo_tag && req.has(r.photo_tag) ? required++ : extras++)
  return { extras, required }
}
/** At most this many photos under the required tags on one visit (3 per angle: a retake or two, never unlimited). */
export const CREW_VISIT_REQUIRED_PHOTO_CAP = 12
