/**
 * Which /ops/schedule view opens when none is asked for: All work for a company that has visits (`openingView`), else Week.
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

/**
 * The view to open. With no view asked for, service plans alone are not enough for All work: a company that switched them on
 * and has no visits opens on Week. `hasVisits` is read only then; if it fails, Week.
 */
export async function openingView(visitsOn: boolean, requested: string | undefined | null, hasVisits: () => Promise<boolean>): Promise<ScheduleView> {
  if (visitsOn && !requested && !(await hasVisits().catch(() => false))) return 'board'
  return scheduleViewFor(visitsOn, requested)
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
