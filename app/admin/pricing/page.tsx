import { redirect } from 'next/navigation'

import { pickTab, pricingTabsFor } from '@/lib/admin-tabs'
import { requireAuth } from '@/lib/auth'

import PricingScreen from './PricingScreen'

export const dynamic = 'force-dynamic'

/**
 * Pricing. Which tabs exist for this person is decided here, on the server. This address was the service types screen,
 * so with no `?tab=` it still opens that one; menus and cards link to the price book with `?tab=price-book`.
 */
export default async function PricingPage({ searchParams }: { searchParams?: { tab?: string } }) {
  const { profile } = await requireAuth()
  const tabs = pricingTabsFor(profile.role)
  if (tabs.length === 0) redirect('/dashboard')
  return <PricingScreen tabs={tabs} active={pickTab(tabs, searchParams?.tab ?? 'services')} />
}
