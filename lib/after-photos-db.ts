/**
 * Server side of "Required after photos": the company's switches, which of the four tagged photos a work order has, and the one
 * gate the crew phone routes call before a stop / visit is marked done. Reads only; the photos themselves go through the existing
 * upload (lot stop: the trade crew link; visit: the visit photo API).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { afterPhotosOn, afterPhotosRefusal } from '@/lib/after-photos'
import { REQUIRED_FINAL_PHOTO_TAGS, missingRequiredPhotoTags } from '@/lib/final-photo-tags'
import { loadOrgProfile } from '@/lib/org-profile'
import { readTimeTrackingSettings } from '@/lib/time-tracking'
import { orgDb } from '@/lib/supabase/org-db'

export type AfterPhotoRules = { lot: boolean; visits: boolean }

/** The owner's two checkboxes, else the profile default (ON for lawn & landscape). An unreadable setting is OFF (fails closed to "no new rule"). */
export async function loadAfterPhotoRules(admin: SupabaseClient, orgId: string): Promise<AfterPhotoRules> {
  try {
    const { data, error } = await admin.from('orgs').select('tt:settings->timeTracking').eq('id', orgId).maybeSingle()
    if (error) throw error
    const s = readTimeTrackingSettings((data as { tt?: unknown } | null)?.tt ?? {})
    const profileId = (await loadOrgProfile(admin, orgId)).id
    return { lot: afterPhotosOn(s.lotAfterPhotos, profileId), visits: afterPhotosOn(s.visitAfterPhotos, profileId) }
  } catch (e) {
    console.error('[after-photos] setting not readable, treating as off', orgId, e)
    return { lot: false, visits: false }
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

/** Is this job on a builder's lot (its property has a lot)? Read error = false (the office reason is only asked for a lot). */
export async function jobIsOnLot(admin: SupabaseClient, orgId: string, jobId: string): Promise<boolean> {
  try {
    const db = orgDb(admin, orgId)
    const { data: job } = await db.from('production_jobs').select('property_id').eq('id', jobId).maybeSingle()
    const propertyId = (job as { property_id?: string | null } | null)?.property_id
    if (!propertyId) return false
    const { data: prop } = await db.from('properties').select('lot').eq('id', propertyId).maybeSingle()
    return !!(prop as { lot?: string | null } | null)?.lot
  } catch {
    return false
  }
}
