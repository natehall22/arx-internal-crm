'use client'

import * as React from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'

import { cn } from '@/lib/cn'

export const Tabs = TabsPrimitive.Root

/**
 * Scrolls sideways on a phone instead of wrapping; every trigger is a 44px tap target. Labels are the readable muted ink; the selected
 * one is dark with the only underline, in the company's accent. No color transition: the old tab's underline faded out beside the new
 * one, so two looked selected.
 */
export const TabsList = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>>(
  ({ className, ...props }, ref) => (
    <TabsPrimitive.List ref={ref} className={cn('flex gap-1 overflow-x-auto border-b border-surface-line', className)} {...props} />
  )
)
TabsList.displayName = 'TabsList'

export const TabsTrigger = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>>(
  ({ className, ...props }, ref) => (
    <TabsPrimitive.Trigger
      ref={ref}
      className={cn(
        'min-h-tap shrink-0 border-b-2 border-transparent px-4 text-ui-sm font-medium text-ink-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 data-[state=active]:[border-bottom-color:var(--theme-accent-ink,var(--theme-accent,#6a6119))] data-[state=active]:font-semibold data-[state=active]:text-ink',
        className
      )}
      {...props}
    />
  )
)
TabsTrigger.displayName = 'TabsTrigger'

export const TabsContent = TabsPrimitive.Content
