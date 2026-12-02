import * as React from 'react'

import Nav from '@/components/Nav'
import { BottomBar } from '@/components/ui/bottom-bar'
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
  return (
    <div className="min-h-screen bg-surface-subtle">
      {nav ? <Nav /> : null}
      <main className={cn('mx-auto flex flex-col gap-4 px-4 py-4 sm:px-6', WIDTH[width], bottomBar && (inlineAt === 'lg' ? 'pb-28 lg:pb-4' : 'pb-28 sm:pb-4'), className)}>
        {children}
        {bottomBar ? <BottomBar nav={nav} inlineAt={inlineAt}>{bottomBar}</BottomBar> : null}
      </main>
    </div>
  )
}
