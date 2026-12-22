/**
 * Server read of the "Finished jobs" photo rule (`jobPhotosRequired`, lib/after-photos.ts). Its own small module (no Next imports)
 * because data health, crew incentives and the trade completer all read it. Not tied to the service plans module.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { AFTER_PHOTOS_SETTINGS_KEY, jobPhotosRequired, readAfterPhotosSettings } from '@/lib/after-photos'
import { storedProfileId } from '@/lib/industry-profiles'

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
