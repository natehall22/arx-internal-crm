import type { SupabaseClient } from '@supabase/supabase-js'

import { readCrewDayHours, readCrewLinkGraceHours, readWeekStartDay } from '@/lib/crew-day'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'

/** The company's crew day (hours), the day its schedule week starts on and the hours finished work stays open on crew links: one read of `orgs.settings.scheduling`. */
export async function loadCrewDaySettings(admin: SupabaseClient, orgId: string, opts: { /** Throw on a failed read instead of using the defaults (crew link access fails closed). */ strict?: boolean } = {}): Promise<{ hours: number; weekStartDay: number; linkGraceHours: number }> {
  const { data, error } = await admin.from('orgs').select(`stored:settings->${SCHEDULING_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
  if (error && opts.strict) throw error
  const stored = (data as { stored?: unknown } | null)?.stored
  return { hours: readCrewDayHours(stored), weekStartDay: readWeekStartDay(stored), linkGraceHours: readCrewLinkGraceHours(stored) }
}

export async function loadCrewDayHours(admin: SupabaseClient, orgId: string): Promise<number> {
  return (await loadCrewDaySettings(admin, orgId)).hours
}
