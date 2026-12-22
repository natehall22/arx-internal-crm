/**
 * The ONE reader of a visit's arrival window + Emergency flag (work_orders.arrive_start / arrive_end / emergency, migration
 * 202612220210, NOT applied). Kept apart from the visit readers' column lists on purpose: every visit screen keeps working before
 * the migration (a missing column reads as "not ready", every visit as no window). Display reads never throw.
 * The one WRITER is applyVisitAction 'time' (lib/service-plans-db.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { chunks } from '@/lib/id-chunks'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { readVisitTime, type VisitTime } from '@/lib/visit-window'

const COLS = 'id, arrive_start, arrive_end, emergency'
const missing = (error: { code?: string; message?: string } | null) => isMissingColumn(error, 'arrive_start') || isMissingColumn(error, 'arrive_end') || isMissingColumn(error, 'emergency')

/**
 * Times of these work orders (this company's only). `ready: false` = the database update is not in (every visit has no window).
 * `failed: true` = another read error: display treats it as no window; a writer must refuse.
 */
export async function loadVisitTimes(admin: SupabaseClient, orgId: string, ids: readonly string[]): Promise<{ ready: boolean; failed?: boolean; by: Map<string, VisitTime> }> {
  const by = new Map<string, VisitTime>()
  const uniq = Array.from(new Set(ids.filter(Boolean)))
  try {
    for (const slice of chunks(uniq)) {
      const { data, error } = await orgDb(admin, orgId).from('work_orders').select(COLS).in('id', slice)
      if (error) {
        if (missing(error)) return { ready: false, by: new Map() }
        console.error('[visit times] read failed', error)
        return { ready: true, failed: true, by: new Map() }
      }
      for (const r of (data ?? []) as Array<{ id: string; arrive_start: unknown; arrive_end: unknown; emergency: unknown }>) by.set(r.id, readVisitTime(r))
    }
  } catch (e) {
    console.error('[visit times] read failed', e)
    return { ready: true, failed: true, by: new Map() }
  }
  return { ready: true, by }
}

/** Is the database update in? (A screen hides the fields with a plain note when not.) A read error other than "missing" = not shown. */
export async function visitTimesReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { error } = await orgDb(admin, orgId).from('work_orders').select(COLS).limit(1)
    if (error && !missing(error)) console.error('[visit times] probe failed', error)
    return !error
  } catch (e) {
    console.error('[visit times] probe failed', e)
    return false
  }
}
