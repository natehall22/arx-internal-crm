'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'

import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

/** The tabs of a merged Settings page: each one is an address (`?tab=`). One tab alone shows no tab row. */
export default function PageTabs({ base, label, tabs, active, children }: {
  base: string
  label: string
  tabs: ReadonlyArray<{ id: string; label: string }>
  active: string
  children: React.ReactNode
}) {
  const router = useRouter()
  // The new tab is asked of the server: it lights up and the loading shape shows at once.
  const [pending, startTransition] = React.useTransition()
  const [asked, setAsked] = React.useState(active)
  if (tabs.length < 2) return <>{children}</>
  return (
    <Tabs
      value={pending ? asked : active}
      // Replace, not push: Back leaves the page in one tap.
      onValueChange={(id) => {
        setAsked(id)
        startTransition(() => router.replace(`${base}?tab=${id}`))
      }}
      className="flex min-w-0 flex-col gap-6"
    >
      <TabsList aria-label={label}>
        {tabs.map((t) => (
          <TabsTrigger key={t.id} value={t.id}>{t.label}</TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={pending ? asked : active} className="min-w-0">
        {pending ? (
          <div role="status">
            <span className="sr-only">Loading...</span>
            <Skeleton className="h-64" />
          </div>
        ) : children}
      </TabsContent>
    </Tabs>
  )
}
