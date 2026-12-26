/**
 * Which /ops/schedule view opens when none is asked for: All work for a company with service plans, else Week.
 * `day` = Dispatch (by crew); `board` = Week (crews × days; `?view=week` too); `calendar` = Month (`?view=month` too).
 * A link that means Visits says `?view=visits` (the page also reads an older `?from=` / `?focus=` link as Visits).
 */
export type ScheduleView = 'visits' | 'board' | 'calendar' | 'all' | 'day'

export function scheduleViewFor(visitsOn: boolean, requested: string | undefined | null): ScheduleView {
  if (requested === 'calendar' || requested === 'month') return 'calendar'
  if (requested === 'week') return 'board'
  if (requested === 'day') return 'day'
  // Visits and All work exist only for a company with service plans (others keep Week / Month / Day).
  if (!visitsOn || requested === 'board') return 'board'
  return !requested || requested === 'all' ? 'all' : 'visits'
}

/** `more` = the rest of a label, left off a phone ("Day · crews"). */
export type ScheduleTab = { key: ScheduleView; label: string; more?: string; href: string }

/** The view tabs, in order. `visitsWord` follows the company profile (lawn: "Service"). */
export function scheduleTabs(visitsOn: boolean, visitsWord: string): ScheduleTab[] {
  return [
    ...(visitsOn
      ? ([
          { key: 'all', label: 'All work', href: '/ops/schedule?view=all' },
          { key: 'visits', label: visitsWord, href: '/ops/schedule?view=visits' },
        ] as ScheduleTab[])
      : []),
    { key: 'day', label: 'Day', more: ' · crews', href: '/ops/schedule?view=day' },
    { key: 'board', label: 'Week', href: visitsOn ? '/ops/schedule?view=week' : '/ops/schedule' },
    { key: 'calendar', label: 'Month', href: '/ops/schedule?view=month' },
  ]
}
