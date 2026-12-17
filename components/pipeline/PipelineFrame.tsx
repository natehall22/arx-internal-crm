'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { PageShell } from '@/components/ui/page-shell'
import { Button } from '@/components/ui/button'
import NewCustomerPlan from '@/components/service-plans/NewCustomerPlan'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { PageHeader } from '@/components/ui/page-header'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { PipelineTabs } from '@/lib/pipeline-tabs'

/** The two views live at their own addresses (so every old link, bookmark and "back" keeps working); the tabs just go between them. */
export const PIPELINE_PATH = { leads: '/leads', deals: '/opportunities' } as const

/**
 * ONE page, two views of the same pipeline: Leads and Opportunities. UI only — each view keeps its own data, filters and saved views.
 * A person who may open only one of the two sees no tab row.
 */
export function PipelineFrame({ active, tabs, children }: { active: keyof typeof PIPELINE_PATH; tabs: PipelineTabs; children: React.ReactNode }) {
  const router = useRouter()
  const both = tabs.leads && tabs.deals
  const startAll = !useOrgFeatures().squaresPricing
  // The Leads view's one "start something" button lives in the header (full width under the title on a phone).
  const newButton =
    active !== 'leads' ? null : startAll ? (
      <NewCustomerPlan size="lg" className="w-full sm:w-auto" />
    ) : (
      <Button asChild size="lg" className="w-full sm:w-auto">
        <Link href="/leads/new">New lead</Link>
      </Button>
    )
  return (
    <PageShell width="detail" className="gap-4">
      <PageHeader title="Pipeline" className="pb-0" primary={newButton} />
      {both ? (
        <Tabs value={active} onValueChange={(v) => router.push(PIPELINE_PATH[v as keyof typeof PIPELINE_PATH])}>
          <TabsList aria-label="Pipeline views">
            <TabsTrigger value="leads">Leads</TabsTrigger>
            <TabsTrigger value="deals">Opportunities</TabsTrigger>
          </TabsList>
        </Tabs>
      ) : null}
      {children}
    </PageShell>
  )
}
