'use client'

import Link from 'next/link'

import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { cn } from '@/lib/cn'
import { roofingOr } from '@/lib/org-profile'

/**
 * The two price screens behind the ONE "Pricing & price book" Settings entry. Each screen renders this above its title; neither screen's
 * contents moved. `showServicePrices` = the viewer may open Service types & prices (`canEditPriceLists`, the same admin / operations rule the page and its API use).
 */
export const PRICE_BOOK_TABS = [
  { id: 'items', label: 'Price book & add-ons', href: '/admin/proposals' },
  { id: 'prices', label: 'Service types & prices', href: '/admin/pricing' },
] as const

export default function PriceBookTabs({ active, showServicePrices }: { active: 'items' | 'prices'; showServicePrices: boolean }) {
  const profile = useOrgProfile()
  // Roofing keeps "Price book & add-ons"; every other company has plain items (Nathan, 2026-12-02).
  const itemsLabel = roofingOr(profile, 'Price book & add-ons', 'Price book')
  const tabs = PRICE_BOOK_TABS.filter((t) => t.id === 'items' || showServicePrices).map((t) => (t.id === 'items' ? { ...t, label: itemsLabel } : t))
  if (tabs.length < 2) return null
  return (
    <nav aria-label="Pricing" data-testid="price-book-tabs" className="mb-4 flex flex-wrap gap-2">
      {tabs.map((t) => (
        <Link
          key={t.id}
          href={t.href}
          aria-current={t.id === active ? 'page' : undefined}
          className={cn(
            'inline-flex min-h-[44px] items-center rounded-lg border px-4 py-2 text-sm font-semibold',
            t.id === active ? 'border-indigo-700 bg-indigo-700 text-white' : 'border-gray-300 bg-white text-[#2c2c2a] hover:border-indigo-400',
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  )
}
