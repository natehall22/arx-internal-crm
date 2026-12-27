/**
 * Daily welcome (owner request 2026-12-18): the first time a person opens the CRM on a company day, a card greets them by first
 * name with the date and the day's quote (lib/daily-quotes.ts). Client-safe helpers; the server side is
 * lib/daily-welcome-server.ts, the screen components/DailyWelcome.tsx, the route /api/me/welcome.
 *
 * - Company switch: `orgs.settings.daily_welcome_enabled`, ON unless explicitly `false`; written only by PATCH
 *   /api/admin/settings `type: 'daily_welcome'` (owners) through `mergeOrgSettings`. A plain setting, not a plan module
 *   (lib/org-features.ts), so a plan never hides it.
 * - Once a day per person across devices: the company date it was shown is stamped in `users.ui_prefs.lastWelcomeDate`
 *   (existing column, written by the one per-key writer lib/user-prefs.ts; no migration).
 * - The day, the greeting and the date line are worked out in the company time zone (lib/timezone.ts), never the phone clock.
 */
import type { DailyQuote } from '@/lib/daily-quotes'
import { isPublicPath } from '@/lib/public-paths'

export const DAILY_WELCOME_ENABLED_KEY = 'daily_welcome_enabled'
export const WELCOME_PREF_KEY = 'lastWelcomeDate'

export type WelcomePayload = {
  /** The company day (YYYY-MM-DD) this welcome is for; the stamp the POST writes. */
  today: string
  greeting: string
  firstName: string
  dateLabel: string
  quote: DailyQuote
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** ON unless the company saved `false`. */
export function readDailyWelcomeEnabled(settings: unknown): boolean {
  return asObject(settings)[DAILY_WELCOME_ENABLED_KEY] !== false
}

/** A save from the Settings card: `{ enabled: boolean }` → the key to merge, or why not. */
export function parseDailyWelcomePatch(body: unknown): { set: Record<string, boolean> } | { error: string } {
  const enabled = asObject(body).enabled
  if (typeof enabled !== 'boolean') return { error: 'enabled must be true or false' }
  return { set: { [DAILY_WELCOME_ENABLED_KEY]: enabled } }
}

/** 4:00–11:59 morning, 12:00–16:59 afternoon, otherwise evening (late-night openers get "evening", not "morning"). */
export function greetingForHour(hour: number): string {
  if (hour >= 4 && hour < 12) return 'Good morning'
  if (hour >= 12 && hour < 17) return 'Good afternoon'
  return 'Good evening'
}

/** "Friday, December 18, 2026" for a calendar day (read at UTC noon, so no zone can move it). */
export function welcomeDateLabel(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(d)
}

/** The first word of the person's name; blank name → '' (the card then reads "Good morning"). */
export function firstNameOf(fullName: unknown): string {
  const s = typeof fullName === 'string' ? fullName.trim() : ''
  return s ? s.split(/\s+/)[0] : ''
}

/** Whether the welcome is due: switch on, not a support session, and not already shown on this company day. */
export function welcomeDue(input: { enabled: boolean; support: boolean; uiPrefs: unknown; today: string }): boolean {
  if (!input.enabled || input.support) return false
  return asObject(input.uiPrefs)[WELCOME_PREF_KEY] !== input.today
}

/**
 * Pages that never show it: every logged-out page (quotes, messages, signing, portal, crew day pages, login — lib/public-paths.ts),
 * plus the OAuth hand-off, the platform support area and the test harness.
 */
export function welcomeHiddenOnPath(pathname: string | null | undefined): boolean {
  if (!pathname || isPublicPath(pathname)) return true
  return ['/oauth', '/support', '/dev-harness'].some((p) => pathname === p || pathname.startsWith(`${p}/`))
}
