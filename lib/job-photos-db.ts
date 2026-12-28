/**
 * Server read of the "Finished jobs" photo rule (`jobPhotosRequired`, lib/after-photos.ts). Its own small module (no Next imports)
 * because data health, crew incentives and the trade completer all read it. Not tied to the service plans module.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { AFTER_PHOTOS_SETTINGS_KEY, asksByTrade, jobPhotosRequired, readAfterPhotosSettings } from '@/lib/after-photos'
import { storedProfileId } from '@/lib/industry-profiles'
import { chunks } from '@/lib/id-chunks'
import { lotLabel } from '@/lib/properties'

/** An unreadable setting keeps the four photos required. */
export async function loadJobPhotosRequired(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
    if (error) throw error
    const settings = (data as { settings?: Record<string, unknown> | null } | null)?.settings ?? {}
    return jobPhotosRequired(readAfterPhotosSettings(settings[AFTER_PHOTOS_SETTINGS_KEY]).jobs, storedProfileId(settings))
  } catch (e) {
    console.error('[job-photos] rule not readable, keeping the photos required', orgId, e)
    return true
  }
}

/** Does this crew's part need the four photos? */
export type JobPhotoRule = (trade: string | null | undefined, jobId?: string | null) => boolean

/**
 * The rule per crew, for the jobs asked about. On a company asked by trade, a builder's lot job still needs all four whatever
 * the trade while the "Lot stops" rule is on (the builder's proof the work was in). Unreadable = required.
 */
export async function loadJobPhotoRule(admin: SupabaseClient, orgId: string, jobIds: readonly string[] = []): Promise<JobPhotoRule> {
  try {
    const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
    if (error) throw error
    const settings = (data as { settings?: Record<string, unknown> | null } | null)?.settings ?? {}
    const setting = readAfterPhotosSettings(settings[AFTER_PHOTOS_SETTINGS_KEY]).jobs
    const profileId = storedProfileId(settings)
    const lots = setting === null && asksByTrade(profileId) && jobPhotosRequired(setting, profileId) ? await lotJobsUnderRule(admin, orgId, jobIds) : new Set<string>()
    return (trade, jobId) => (!!jobId && lots.has(jobId)) || jobPhotosRequired(setting, profileId, trade)
  } catch (e) {
    console.error('[job-photos] rule not readable, keeping the photos required', orgId, e)
    return () => true
  }
}

/** Which of these jobs are on a builder's lot, while "Lot stops" photos are on (the same test as `jobIsOnLot`). */
async function lotJobsUnderRule(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  const ids = Array.from(new Set(jobIds.filter(Boolean)))
  if (ids.length === 0) return out
  // Loaded here so the many importers of this module don't pull in the feature switches.
  const { loadAfterPhotoRules } = await import('@/lib/after-photos-db')
  if (!(await loadAfterPhotoRules(admin, orgId)).lot) return out
  const onProperty: Array<{ id: string; property_id: string | null }> = []
  for (const part of chunks(ids, 100)) {
    const { data, error } = await admin.from('production_jobs').select('id, property_id').eq('org_id', orgId).in('id', part)
    if (error) throw error
    onProperty.push(...((data ?? []) as typeof onProperty).filter((j) => j.property_id))
  }
  const lotProperties = new Set<string>()
  for (const part of chunks(Array.from(new Set(onProperty.map((j) => j.property_id as string))), 100)) {
    const { data, error } = await admin.from('properties').select('id, community, lot').eq('org_id', orgId).in('id', part)
    if (error) throw error
    for (const p of (data ?? []) as Array<{ id: string; community: string | null; lot: string | null }>) if (lotLabel(p) !== null) lotProperties.add(p.id)
  }
  for (const j of onProperty) if (lotProperties.has(j.property_id as string)) out.add(j.id)
  return out
}
