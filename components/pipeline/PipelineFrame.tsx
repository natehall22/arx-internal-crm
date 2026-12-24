'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Plus } from 'lucide-react'

import { PageShell } from '@/components/ui/page-shell'
import { Button } from '@/components/ui/button'
import NewCustomerPlan from '@/components/service-plans/NewCustomerPlan'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { PageHeader } from '@/components/ui/page-header'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { PipelineTabs } from '@/lib/pipeline-tabs'

/** The two views live at their own addresses (so every old link, bookmark and "back" keeps working); the tabs just go between them. */
export const PIPELINE_PATH = { leads: '/leads', deals: '/opportunities' } as const

type Slots = { meta: HTMLElement | null; actions: HTMLElement | null }
const FrameSlots = React.createContext<Slots | null>(null)

/** What a view puts in the Pipeline header: its live count (under the title) and its view switch. Outside the frame it draws in place. */
export function PipelineHeader({ meta, actions }: { meta?: React.ReactNode; actions?: React.ReactNode }) {
  const slots = React.useContext(FrameSlots)
  if (!slots) return <>{meta ? <div className="text-ui-base text-ink">{meta}</div> : null}{actions}</>
  return (
    <>
      {slots.meta && meta ? createPortal(meta, slots.meta) : null}
      {slots.actions && actions ? createPortal(actions, slots.actions) : null}
    </>
  )
}

/**
 * ONE page, two views of the same pipeline: Leads and Opportunities. UI only — each view keeps its own data, filters and saved views.
 * A person who may open only one of the two sees no tab row.
 */
export function PipelineFrame({ active, tabs, children }: { active: keyof typeof PIPELINE_PATH; tabs: PipelineTabs; children: React.ReactNode }) {
  const router = useRouter()
  const both = tabs.leads && tabs.deals
  const startAll = !useOrgFeatures().squaresPricing
  const [meta, setMeta] = React.useState<HTMLElement | null>(null)
  const [actions, setActions] = React.useState<HTMLElement | null>(null)
  const slots = React.useMemo(() => ({ meta, actions }), [meta, actions])
  // The Leads view's one "start something" button: on the title row (an icon on a phone).
  const newButton =
    active !== 'leads' ? null : startAll ? (
      <NewCustomerPlan size="md" iconOnPhone />
    ) : (
      <Button asChild className="max-sm:min-w-tap max-sm:px-0">
        <Link href="/leads/new">
          <Plus aria-hidden="true" className="h-5 w-5" strokeWidth={2} />
          <span className="max-sm:sr-only">New lead</span>
        </Link>
      </Button>
    )
  return (
    <PageShell width="list">
      <PageHeader title="Pipeline" className="pb-0" inline meta={<div ref={setMeta} className="min-h-6 text-ui-base text-ink empty:max-sm:min-h-0" />} actions={<div ref={setActions} className="contents" />} primary={newButton} />
      {both ? (
        <Tabs value={active} onValueChange={(v) => router.push(PIPELINE_PATH[v as keyof typeof PIPELINE_PATH])}>
          <TabsList aria-label="Pipeline views">
            <TabsTrigger value="leads">Leads</TabsTrigger>
            <TabsTrigger value="deals">Opportunities</TabsTrigger>
          </TabsList>
        </Tabs>
      ) : null}
      <FrameSlots.Provider value={slots}>{children}</FrameSlots.Provider>
    </PageShell>
  )
}
