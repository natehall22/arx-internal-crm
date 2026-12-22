import type { SupabaseClient } from '@supabase/supabase-js'

import { readCrewDayHours, readWeekStartDay } from '@/lib/crew-day'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'

/** The company's crew day (hours) and the day its schedule week starts on: one read of `orgs.settings.scheduling`. */
export async function loadCrewDaySettings(admin: SupabaseClient, orgId: string): Promise<{ hours: number; weekStartDay: number }> {
  const { data } = await admin.from('orgs').select(`stored:settings->${SCHEDULING_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
  const stored = (data as { stored?: unknown } | null)?.stored
  return { hours: readCrewDayHours(stored), weekStartDay: readWeekStartDay(stored) }
}

export async function loadCrewDayHours(admin: SupabaseClient, orgId: string): Promise<number> {
  return (await loadCrewDaySettings(admin, orgId)).hours
}
