import type { SupabaseClient } from '@supabase/supabase-js'

import { DEFAULT_DAILY_SCHEDULE_HOUR, DEFAULT_NOTICE_WINDOW_DAYS, parseDailyScheduleHour, parseNoticeWindowDays, readCrewDayHours, readCrewLinkGraceHours, readNoticeDelayMinutes, readWeekStartDay } from '@/lib/crew-day'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'

/** The company's crew day (hours), the day its schedule week starts on and the hours finished work stays open on crew links: one read of `orgs.settings.scheduling`. */
export async function loadCrewDaySettings(admin: SupabaseClient, orgId: string, opts: { /** Throw on a failed read instead of using the defaults (crew link access fails closed). */ strict?: boolean } = {}): Promise<{ hours: number; weekStartDay: number; linkGraceHours: number; noticeDelayMinutes: number; noticeWindowDays: number; dailyScheduleHour: number }> {
  const { data, error } = await admin.from('orgs').select(`stored:settings->${SCHEDULING_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
  if (error && opts.strict) throw error
  const stored = (data as { stored?: unknown } | null)?.stored
  return { hours: readCrewDayHours(stored), weekStartDay: readWeekStartDay(stored), linkGraceHours: readCrewLinkGraceHours(stored), noticeDelayMinutes: readNoticeDelayMinutes(stored), noticeWindowDays: parseNoticeWindowDays((stored as { noticeWindowDays?: unknown } | null | undefined)?.noticeWindowDays) ?? DEFAULT_NOTICE_WINDOW_DAYS, dailyScheduleHour: parseDailyScheduleHour((stored as { dailyScheduleHour?: unknown } | null | undefined)?.dailyScheduleHour) ?? DEFAULT_DAILY_SCHEDULE_HOUR }
}

export async function loadCrewDayHours(admin: SupabaseClient, orgId: string): Promise<number> {
  return (await loadCrewDaySettings(admin, orgId)).hours
}

/** When crews are told about schedule changes (lib/schedule-notices.ts). `dailyHour` null = no daily overview. */
export async function loadOrgScheduleNoticeSettings(admin: SupabaseClient, orgId: string): Promise<{ delayMinutes: number; windowDays: number; dailyHour: number | null }> {
  const s = await loadCrewDaySettings(admin, orgId)
  return { delayMinutes: s.noticeDelayMinutes, windowDays: s.noticeWindowDays, dailyHour: s.dailyScheduleHour < 0 ? null : s.dailyScheduleHour }
}
