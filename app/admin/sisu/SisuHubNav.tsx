'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'

import { cn } from '@/lib/cn'

const HOME = '/admin/sisu/incentives'
const POINTS = '/admin/sisu/points'
const STORE = '/sisu/store/manage'
const TABS = [
  { label: 'Heats', href: HOME, count: 'heats' },
  { label: 'Prizes to hand out', href: `${HOME}?tab=prizes` },
  { label: 'Contests', href: '/admin/sisu/contests' },
  { label: 'Points', href: POINTS },
  { label: 'Prize store', href: STORE },
  { label: 'Badges', href: `${HOME}?tab=badges`, count: 'badges' },
  { label: 'Setter ramp', href: '/admin/sisu/setter-ramp' },
  { label: 'Accountability', href: '/admin/sisu/accountability' },
] as const

/** How many heats and badges there are: the incentives screen loads them, this row (drawn by the layout) shows them. */
export type SisuCounts = { heats: number; badges: number }
let counts: SisuCounts | null = null
const listeners = new Set<() => void>()
export function showSisuCounts(next: SisuCounts | null) {
  counts = next
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

export default function SisuHubNav({ showIncentives = true, showPay = true, showPoints = false }: { showIncentives?: boolean; /** Owner / admin: what each action is worth, and the prize store. */ showPoints?: boolean; /** Payroll is on: Setter Ramp is a pay tool. */ showPay?: boolean }) {
  const pathname = usePathname()
  const searchTab = useSearchParams().get('tab')
  const shownCounts = useSyncExternalStore(subscribe, () => counts, () => null)
  const current = pathname === HOME ? (searchTab === 'badges' || searchTab === 'prizes' ? `${HOME}?tab=${searchTab}` : HOME) : pathname
  // A tap moves the underline at once; the page follows when the server has answered.
  const [tapped, setTapped] = useState<string | null>(null)
  useEffect(() => { setTapped(null) }, [current])
  // Setter Ramp is pay (weekly floor, commission rate): it stays when incentives are switched off. Bonus approval is
  // pay too and lives under Money → Bonuses (/admin/bonuses), not here.
  const visibleTabs = TABS.filter((tab) => (tab.href === '/admin/sisu/setter-ramp' ? showPay : showIncentives && ((tab.href !== POINTS && tab.href !== STORE) || showPoints)))

  // On a phone the row scrolls: keep the current tab in view. Only the row moves, never the page.
  const row = useRef<HTMLElement>(null)
  useEffect(() => {
    const nav = row.current
    const on = nav?.querySelector<HTMLElement>('[aria-current="page"]')
    if (nav && on) nav.scrollLeft = on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2
  }, [current, shownCounts])

  return (
    <nav ref={row} aria-label="Sisu program sections" className="relative flex gap-1 overflow-x-auto border-b border-surface-line">
      {visibleTabs.map((tab) => {
        const lined = tab.href === (tapped ?? current)
        return (
          <Link
            key={tab.href}
            href={tab.href}
            scroll={false}
            aria-current={tab.href === current ? 'page' : undefined}
            onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) setTapped(tab.href) }}
            className={cn(
              'inline-flex min-h-tap shrink-0 items-center whitespace-nowrap border-b-2 px-4 text-ui-sm text-ink focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
              lined ? 'font-semibold [border-bottom-color:var(--theme-accent-ink,var(--theme-accent,#6a6119))]' : 'border-transparent font-medium',
            )}
          >
            {'count' in tab && shownCounts ? `${tab.label} (${shownCounts[tab.count]})` : tab.label}
          </Link>
        )
      })}
    </nav>
  )
}
