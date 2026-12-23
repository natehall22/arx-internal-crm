/**
 * The Gopher's rules in numbers (pure, client-safe). Constants, not settings: a company chooses one thing, whether it gets the
 * suggestions at all (`orgs.settings.gopher.areas`, owners, PATCH /api/admin/gopher; nothing stored = on). `lookedOn` beside it is the
 * cron's own mark (the company day it last finished), so a run cut short goes on with the companies it missed. Each writer sets only
 * its own key (mergeOrgSettings path ['gopher']).
 */
export const GOPHER_SETTINGS_KEY = 'gopher'

export const GOPHER = {
  /** Recent work = the last 2 weeks, or back to the last 10 homes when that is further, in whole weeks, never more than 12. */
  recentWeeks: 2,
  recentHomes: 10,
  maxWeeks: 12,
  /** The comparison: the equal-length periods that fit in this many weeks before (at least one), averaged. */
  beforeWeeks: 10,
  radiusMiles: 1,
  /** Fewest homes in an area; the smaller number when the period had to be stretched (a company with few, big jobs). */
  minHomes: 5,
  minHomesStretched: 3,
  /** More than usual = at least this many times the usual homes. */
  surgeTimes: 2,
  /** An area that is simply always busy: this share of all recent homes, and not falling. */
  steadySharePct: 30,
  steadyFloor: 0.8,
  minMappedPct: 70,
  quietDays: 60,
  knockedDoors: 30,
  knockDays: 60,
} as const

/** How far back the work is read: the longest period, and as long again to compare with. */
export const GOPHER_LOAD_WEEKS = GOPHER.maxWeeks * 2

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

export const areaSuggestionsOn = (stored: unknown): boolean => asObject(stored).areas !== false
export const gopherLookedOn = (stored: unknown): string | null => {
  const v = asObject(stored).lookedOn
  return typeof v === 'string' ? v : null
}
