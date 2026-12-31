import Link from 'next/link'

import { REPORTS_TAB_HREF, type ReportsTabKey } from '@/lib/reports-tabs'

const LABEL: Record<ReportsTabKey, string> = { overview: 'Overview', forecast: 'Forecast', coaching: 'Team Coaching' }

/**
 * The ONE tab strip for the Reports pages (Overview, Forecast, Team Coaching): real links, so Back and refresh keep the tab.
 * The caller says which tabs this person may open (Forecast needs reports:financials, Team Coaching the coaching roles,
 * Overview needs reports access) — the strip never decides access itself. It scrolls sideways inside its own box on a phone.
 */
export function ReportsTabs({ active, overview = true, forecast = false, coaching = false }: { active: ReportsTabKey; overview?: boolean; forecast?: boolean; coaching?: boolean }) {
  const shown: ReportsTabKey[] = [overview && 'overview', forecast && 'forecast', coaching && 'coaching'].filter((t): t is ReportsTabKey => !!t)
  if (shown.length < 2) return null
  return (
    <nav aria-label="Reports sections" className="flex gap-1 mb-6 border-b overflow-x-auto">
      {shown.map((t) => (
        <Link
          key={t}
          href={REPORTS_TAB_HREF[t]}
          scroll={false}
          aria-current={active === t ? 'page' : undefined}
          className={`inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap px-2 py-3 sm:px-4 font-medium text-sm border-b-2 -mb-px ${active === t ? 'border-brand-700 text-brand-800' : 'border-transparent text-gray-700 hover:text-gray-900'}`}
        >
          {LABEL[t]}
        </Link>
      ))}
    </nav>
  )
}
