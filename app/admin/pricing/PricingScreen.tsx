'use client'

import PageTabs from '@/components/admin/PageTabs'
import SettingsShell from '@/components/admin/SettingsShell'
import type { PricingTab } from '@/lib/admin-tabs'

import PriceBookPanel from './PriceBookPanel'
import ServiceTypesPanel from './ServiceTypesPanel'

const LABELS: Record<PricingTab, string> = { 'price-book': 'Price book', services: 'Service types' }

export default function PricingScreen({ tabs, active }: { tabs: PricingTab[]; active: PricingTab }) {
  return (
    <SettingsShell width="list" title="Pricing" subtitle="Your price book and what you charge for each type of work">
      <PageTabs base="/admin/pricing" label="Pricing" active={active} tabs={tabs.map((id) => ({ id, label: LABELS[id] }))}>
        {active === 'services' ? <ServiceTypesPanel /> : <PriceBookPanel />}
      </PageTabs>
    </SettingsShell>
  )
}
