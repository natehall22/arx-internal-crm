import type { ReactNode } from 'react'

import { QuickCreate } from '@/components/home/QuickCreate'
import { PageHeader } from '@/components/ui/page-header'
import { cn } from '@/lib/cn'
import type { HomeShortcut, QuickCreateData } from '@/lib/home-actions'

/** What a home screen's server page hands down: the company-day greeting, Quick create and the shortcut tiles. */
export type HomeTop = { dateLabel: string; greeting: string; quickCreate: QuickCreateData; shortcuts: HomeShortcut[] }

export function HomeHeader({ home, actions, className }: { home: HomeTop; actions?: ReactNode; className?: string }) {
  return (
    <PageHeader eyebrow={home.dateLabel} title={home.greeting} actions={actions} primary={<QuickCreate data={home.quickCreate} />} className={cn('rounded-ui border border-surface-line bg-surface px-4 pt-4 shadow-sm sm:px-6 sm:pt-5', className)} />
  )
}
