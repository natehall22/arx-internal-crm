/**
 * "Flag job starts away from the lot" (the crew day flow's location guard): the setting read, server side. Its own small file so the time
 * clock writer can read it without pulling in the feature-switch gate module (lib/after-photos-db.ts re-exports it for the settings door).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { AFTER_PHOTOS_SETTINGS_KEY, readAfterPhotosSettings } from '@/lib/after-photos'
import { loadOrgFeatures } from '@/lib/org-features'

/**
 * OFF unless the owner ticked it (owner decision 2026-12-19: OFF for every company by default). Also OFF while the service plans module is
 * off: its checkbox lives on the Jobs & plans card under that module, so it could not be turned off there. Unreadable = OFF.
 */
export async function loadStartAwayOn(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { data, error } = await admin.from('orgs').select(`ap:settings->${AFTER_PHOTOS_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
    if (error) throw error
    if (readAfterPhotosSettings((data as { ap?: unknown } | null)?.ap ?? {}).startAway !== true) return false
    return (await loadOrgFeatures(admin, orgId)).servicePlans === true
  } catch (e) {
    console.error('[after-photos] start check setting not readable, treating as off', orgId, e)
    return false
  }
}
