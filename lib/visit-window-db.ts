/**
 * The ONE reader of a visit's arrival window + Emergency flag. The window is the work order's existing `scheduled_time_start` /
 * `scheduled_time_end` (always there); `emergency` is migration 202612220210 (NOT applied). Kept apart from the visit readers' column
 * lists so every visit screen keeps working before the migration: a missing `emergency` column = windows still read, every visit not
 * an emergency, `emergencyReady: false`. Display reads never throw. The one WRITER is applyVisitAction 'time' (lib/service-plans-db.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { chunks } from '@/lib/id-chunks'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { readVisitTime, type VisitTime } from '@/lib/visit-window'

const TIME_COLS = 'id, scheduled_time_start, scheduled_time_end'
const ALL_COLS = `${TIME_COLS}, emergency`

/**
 * Times of these work orders (this company's only). `emergencyReady: false` = the flag's database update is not in.
 * `failed: true` = a read error: display treats it as no window; a writer must refuse.
 */
export async function loadVisitTimes(admin: SupabaseClient, orgId: string, ids: readonly string[]): Promise<{ emergencyReady: boolean; failed?: boolean; by: Map<string, VisitTime> }> {
  const by = new Map<string, VisitTime>()
  const uniq = Array.from(new Set(ids.filter(Boolean)))
  let ready = true
  try {
    for (const slice of chunks(uniq)) {
      let res = await orgDb(admin, orgId).from('work_orders').select(ready ? ALL_COLS : TIME_COLS).in('id', slice)
      if (res.error && ready && isMissingColumn(res.error, 'emergency')) {
        ready = false
        res = await orgDb(admin, orgId).from('work_orders').select(TIME_COLS).in('id', slice)
      }
      if (res.error) {
        console.error('[visit times] read failed', res.error)
        return { emergencyReady: ready, failed: true, by: new Map() }
      }
      for (const r of (res.data ?? []) as unknown as Array<{ id: string; scheduled_time_start: unknown; scheduled_time_end: unknown; emergency?: unknown }>) by.set(r.id, readVisitTime(r))
    }
  } catch (e) {
    console.error('[visit times] read failed', e)
    return { emergencyReady: ready, failed: true, by: new Map() }
  }
  return { emergencyReady: ready, by }
}

/** Is the Emergency column in? (A screen hides the Emergency box with a plain note when not; windows work either way.) */
export async function emergencyReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { error } = await orgDb(admin, orgId).from('work_orders').select('id, emergency').limit(1)
    if (error && !isMissingColumn(error, 'emergency')) console.error('[visit times] probe failed', error)
    return !error
  } catch (e) {
    console.error('[visit times] probe failed', e)
    return false
  }
}
