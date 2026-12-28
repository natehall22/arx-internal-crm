'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'

const TABS = [
  { label: 'Heats', href: '/admin/sisu/incentives' },
  { label: 'Contests', href: '/admin/sisu/contests' },
  { label: 'Badges', href: '/admin/sisu/incentives?tab=badges' },
  { label: 'Setter Ramp', href: '/admin/sisu/setter-ramp' },
  { label: 'Accountability', href: '/admin/sisu/accountability' },
] as const

function isTabActive(pathname: string, tab: string, searchTab: string | null): boolean {
  if (tab === '/admin/sisu/incentives') {
    return pathname === '/admin/sisu/incentives' && searchTab !== 'badges'
  }
  if (tab === '/admin/sisu/incentives?tab=badges') {
    return pathname === '/admin/sisu/incentives' && searchTab === 'badges'
  }
  return pathname === tab
}

export default function SisuHubNav({ showIncentives = true, showPay = true }: { showIncentives?: boolean; /** Payroll is on: Setter Ramp is a pay tool. */ showPay?: boolean }) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const searchTab = searchParams.get('tab')
  // Setter Ramp is pay (weekly floor, commission rate): it stays when incentives are switched off. Bonus approval is
  // pay too and lives under Money → Bonuses (/admin/bonuses), not here.
  const visibleTabs = TABS.filter((tab) => (tab.href === '/admin/sisu/setter-ramp' ? showPay : showIncentives))

  return (
    <nav
      aria-label="Sisu program sections"
      className="flex flex-wrap gap-1 rounded-xl border border-surface-line bg-white p-1 max-sm:flex-nowrap max-sm:overflow-x-auto"
    >
      {visibleTabs.map((tab) => {
        const active = isTabActive(pathname, tab.href, searchTab)
        return (
          <Link
            key={tab.href}
            href={tab.href}
            className={`look-chip ${active ? 'look-chip-on ' : ''}inline-flex min-h-[44px] items-center rounded-lg px-4 max-sm:shrink-0 text-sm font-semibold transition ${
              active ? 'bg-brand-700 text-white' : 'text-ink hover:bg-surface-subtle'
            }`}
          >
            {tab.label}
          </Link>
        )
      })}
    </nav>
  )
}
