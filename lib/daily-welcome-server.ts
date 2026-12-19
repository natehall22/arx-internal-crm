import type { SupabaseClient } from '@supabase/supabase-js'

import { quoteForDay } from '@/lib/daily-quotes'
import { firstNameOf, greetingForHour, readDailyWelcomeEnabled, WELCOME_PREF_KEY, welcomeDateLabel, welcomeDue, type WelcomePayload } from '@/lib/daily-welcome'
import { hourInZone, orgTimeZone, ymdInZone } from '@/lib/timezone'
import { setUserPref } from '@/lib/user-prefs'

type Who = { id: string; org_id: string; full_name?: string | null; ui_prefs?: unknown }

/** The company's switch + time zone. A read error answers "off" (no card is better than a wrong one). */
export async function loadDailyWelcomeSettings(admin: SupabaseClient, orgId: string): Promise<{ enabled: boolean; timeZone: string }> {
  const { data, error } = await admin.from('orgs').select('timezone, enabled:settings->daily_welcome_enabled').eq('id', orgId).maybeSingle()
  if (error || !data) return { enabled: false, timeZone: orgTimeZone(null) }
  const row = data as { timezone?: unknown; enabled?: unknown }
  return { enabled: readDailyWelcomeEnabled({ daily_welcome_enabled: row.enabled }), timeZone: orgTimeZone(row.timezone) }
}

/** Today's welcome for this person, or null when it is off, already shown today (any device), or a support session. No writes. */
export async function loadDailyWelcome(admin: SupabaseClient, who: Who, opts: { support: boolean; now?: Date }): Promise<WelcomePayload | null> {
  if (opts.support) return null
  const now = opts.now ?? new Date()
  const org = await loadDailyWelcomeSettings(admin, who.org_id)
  const today = ymdInZone(now, org.timeZone)
  if (!welcomeDue({ enabled: org.enabled, support: opts.support, uiPrefs: who.ui_prefs, today })) return null
  const q = quoteForDay(today)
  return {
    today,
    greeting: greetingForHour(hourInZone(now, org.timeZone)),
    firstName: firstNameOf(who.full_name),
    dateLabel: welcomeDateLabel(today),
    quote: q.reference ? { text: q.text, author: q.author, reference: q.reference } : { text: q.text, author: q.author },
  }
}

/** Mark today's welcome as shown for this person (the company day, worked out here, never sent by the browser). */
export async function stampDailyWelcome(admin: SupabaseClient, who: Who, now: Date = new Date()): Promise<{ ok: boolean; today: string }> {
  const { timeZone } = await loadDailyWelcomeSettings(admin, who.org_id)
  const today = ymdInZone(now, timeZone)
  const { ok } = await setUserPref(admin, { userId: who.id, orgId: who.org_id }, WELCOME_PREF_KEY, today)
  return { ok, today }
}
