import * as React from 'react'

import Nav from '@/components/Nav'
import { cn } from '@/lib/cn'

/** Three page widths only: form = settings and single forms, detail = files, jobs, dashboards, list = boards and big tables. */
const WIDTH = { form: 'max-w-3xl', detail: 'max-w-7xl', list: 'max-w-[1600px]' } as const
export type PageWidth = keyof typeof WIDTH

/**
 * The ONE page frame: <Nav /> (each CRM page renders it itself), the width wrapper, the page padding and, when given,
 * the ONE sticky bottom bar (fixed to the bottom of a phone with the safe-area inset; inline from `inlineAt` up) with the
 * matching bottom padding so the last row is never hidden behind it.
 */
export function PageShell({
  width = 'detail',
  nav = true,
  bottomBar,
  inlineAt = 'sm',
  className,
  children,
}: {
  width?: PageWidth
  nav?: boolean
  bottomBar?: React.ReactNode
  /** Where the bar stops being fixed and sits at the end of the page. */
  inlineAt?: 'sm' | 'lg'
  className?: string
  children: React.ReactNode
}) {
  const fixedOnly = inlineAt === 'lg' ? 'lg:static lg:border-0 lg:bg-transparent lg:px-0 lg:pb-0 lg:pt-4' : 'sm:static sm:border-0 sm:bg-transparent sm:px-0 sm:pb-0 sm:pt-4'
  return (
    <div className="min-h-screen bg-surface-subtle">
      {nav ? <Nav /> : null}
      <main className={cn('mx-auto flex flex-col gap-4 px-4 py-4 sm:px-6', WIDTH[width], bottomBar && (inlineAt === 'lg' ? 'pb-28 lg:pb-4' : 'pb-28 sm:pb-4'), className)}>
        {children}
        {bottomBar ? (
          <div data-testid="page-bottom-bar" className={cn('fixed inset-x-0 bottom-0 z-30 flex items-center gap-2 border-t border-surface-line bg-surface px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3', fixedOnly)}>
            {bottomBar}
          </div>
        ) : null}
      </main>
    </div>
  )
}
