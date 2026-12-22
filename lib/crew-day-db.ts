import type { SupabaseClient } from '@supabase/supabase-js'

import { readCrewDayHours } from '@/lib/crew-day'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'

export async function loadCrewDayHours(admin: SupabaseClient, orgId: string): Promise<number> {
  const { data } = await admin.from('orgs').select(`stored:settings->${SCHEDULING_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
  return readCrewDayHours((data as { stored?: unknown } | null)?.stored)
}
