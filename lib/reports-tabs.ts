/** Roles the Team Coaching page lets in (app/reports/coaching/page.tsx redirects everyone else); the tab uses the same list. */
export const COACHING_ROLES = ['admin', 'sales_manager', 'setter_manager', 'regional_manager', 'rep', 'sales_rep', 'closer', 'canvasser', 'setter'] as const

export const canSeeCoaching = (role: string | null | undefined): boolean => !!role && (COACHING_ROLES as readonly string[]).includes(role)

export type ReportsTabKey = 'overview' | 'forecast' | 'coaching'

export const REPORTS_TAB_HREF: Record<ReportsTabKey, string> = {
  overview: '/reports',
  forecast: '/reports?tab=forecast',
  coaching: '/reports/coaching',
}

/** `?tab=` on /reports: only 'forecast' is a real value; anything else is Overview. */
export const reportsTabFromParam = (tab: string | null | undefined): 'overview' | 'forecast' => (tab === 'forecast' ? 'forecast' : 'overview')
