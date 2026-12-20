/**
 * "Flag job starts away from the lot" (the crew day flow's location guard): the setting read, server side. Its own small file so the time
 * clock writer can read it without pulling in the feature-switch module (lib/after-photos-db.ts re-exports it for the settings door).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { AFTER_PHOTOS_SETTINGS_KEY, afterPhotosOn, readAfterPhotosSettings } from '@/lib/after-photos'
import { loadOrgProfile } from '@/lib/org-profile'

/**
 * "Flag job starts away from the lot": the owner's checkbox, else the profile default (ON for lawn & landscape). Not tied to the service
 * plans module (it guards the time clock's job starts). Reads only through the caller's client; unreadable = OFF.
 */
export async function loadStartAwayOn(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { data, error } = await admin.from('orgs').select(`ap:settings->${AFTER_PHOTOS_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
    if (error) throw error
    const s = readAfterPhotosSettings((data as { ap?: unknown } | null)?.ap ?? {})
    if (typeof s.startAway === 'boolean') return s.startAway
    return afterPhotosOn(null, (await loadOrgProfile(admin, orgId)).id)
  } catch (e) {
    console.error('[after-photos] start check setting not readable, treating as off', orgId, e)
    return false
  }
}

