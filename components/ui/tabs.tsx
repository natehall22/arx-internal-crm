'use client'

import * as React from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'

import { cn } from '@/lib/cn'

export const Tabs = TabsPrimitive.Root

/**
 * Scrolls sideways on a phone instead of wrapping; every trigger is a 44px tap target. Every label is dark ink; the selected one is
 * bold with the only underline. No color transition: the old tab's underline faded out beside the new one, so two looked selected.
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
        'min-h-tap shrink-0 border-b-2 border-transparent px-4 text-ui-sm font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 data-[state=active]:border-brand-700 data-[state=active]:font-bold',
        className
      )}
      {...props}
    />
  )
)
TabsTrigger.displayName = 'TabsTrigger'

export const TabsContent = TabsPrimitive.Content
