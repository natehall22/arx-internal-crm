'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'

import { PageShell } from '@/components/ui/page-shell'
import { PageHeader } from '@/components/ui/page-header'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { PipelineTabs } from '@/lib/pipeline-tabs'

/** The two views live at their own addresses (so every old link, bookmark and "back" keeps working); the tabs just go between them. */
export const PIPELINE_PATH = { leads: '/leads', deals: '/opportunities', customers: '/opportunities?stage=customer' } as const

/**
 * Stage tabs (lib/pipeline-stage.ts): Leads = no quote yet, Opportunities = quote sent, Customers = signed. The list APIs say whether
 * this person gets them (field roles and inside sales keep their lists as they were); the views tell the frame through this.
 */
const StageTabsContext = React.createContext<(on: boolean) => void>(() => {})
export function useSetStageTabs(on: boolean) {
  const set = React.useContext(StageTabsContext)
  React.useEffect(() => {
    set(on)
  }, [on, set])
}

/**
 * ONE page, two views of the same pipeline: Leads and Opportunities. UI only — each view keeps its own data, filters and saved views.
 * A person who may open only one of the two sees no tab row.
 */
export function PipelineFrame({ active, tabs, children }: { active: keyof typeof PIPELINE_PATH; tabs: PipelineTabs; children: React.ReactNode }) {
  const router = useRouter()
  const params = useSearchParams()
  const [stageTabs, setStageTabs] = React.useState(false)
  const both = tabs.leads && tabs.deals
  const value = active === 'deals' && stageTabs && params?.get('stage') === 'customer' ? 'customers' : active
  return (
    <PageShell width="detail" className="gap-4">
      <PageHeader title="Pipeline" className="pb-0" />
      {both ? (
        <Tabs value={value} onValueChange={(v) => router.push(PIPELINE_PATH[v as keyof typeof PIPELINE_PATH])}>
          <TabsList aria-label="Pipeline views">
            <TabsTrigger value="leads">Leads</TabsTrigger>
            <TabsTrigger value="deals">Opportunities</TabsTrigger>
            {stageTabs ? <TabsTrigger value="customers">Customers</TabsTrigger> : null}
          </TabsList>
        </Tabs>
      ) : null}
      <StageTabsContext.Provider value={setStageTabs}>{children}</StageTabsContext.Provider>
    </PageShell>
  )
}
