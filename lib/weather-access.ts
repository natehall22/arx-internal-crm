/**
 * Weather and work: the company facts both routes read (server only). Trades from the company's own list, "roofing company" from
 * its industry profile, the stored limits from `orgs.settings.scheduling.weather`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgProfile } from '@/lib/org-profile'
import { loadOrgTrades, tradeOptions } from '@/lib/org-trades'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'
import { readLimits } from '@/lib/weather-work'

export async function loadWeatherCompany(admin: SupabaseClient, orgId: string) {
  const [org, orgTrades, profile] = await Promise.all([
    admin.from('orgs').select('settings').eq('id', orgId).maybeSingle(),
    loadOrgTrades(admin, orgId),
    loadOrgProfile(admin, orgId),
  ])
  // Unreadable settings must not fall back to limits the owner changed or turned off.
  if (org.error || !org.data) throw new Error('company settings not readable')
  const scheduling = ((org.data as { settings?: Record<string, unknown> | null }).settings ?? {})[SCHEDULING_SETTINGS_KEY] as { weather?: unknown } | undefined
  const trades = tradeOptions(orgTrades)
  const roofing = profile.id === 'roofing'
  return { scheduling, trades, roofing, limits: readLimits(scheduling?.weather, roofing, trades) }
}
