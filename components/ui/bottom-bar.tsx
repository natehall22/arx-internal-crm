import * as React from 'react'

import { cn } from '@/lib/cn'

/** Sits a `nav` bar flush on the phone tab bar (56px tabs + its 1px border). Pass as `className`; the default leaves a gap. */
export const ON_TAB_BAR = 'bottom-[calc(57px+env(safe-area-inset-bottom))]'

/**
 * The ONE sticky bottom bar (phone thumb zone). Fixed to the bottom of the screen until `inlineAt`, then it sits in the page.
 * `nav` = the app shell is on this page: the phone tab bar (Nav, z-40, 4.5rem, md:hidden) is above it, so this bar sits ABOVE
 * the tab bar on a phone, and starts right of the desktop sidebar (md:left-60) while it is still fixed at md–lg. Hidden in print.
 */
export function BottomBar({ nav = false, inlineAt = 'sm', className, children }: { nav?: boolean; inlineAt?: 'sm' | 'lg' | 'never'; className?: string; children: React.ReactNode }) {
  // 'never' = fixed at every width (a long list must not push the one primary action off screen, e.g. Approve a pay week).
  const inline = inlineAt === 'never' ? '' : inlineAt === 'lg' ? 'lg:static lg:border-0 lg:bg-transparent lg:px-0 lg:pb-0 lg:pt-4' : 'sm:static sm:border-0 sm:bg-transparent sm:px-0 sm:pb-0 sm:pt-4'
  const place = nav ? 'bottom-[calc(4.5rem+env(safe-area-inset-bottom))] pb-3 md:bottom-0 md:left-60' : 'bottom-0 pb-[calc(0.75rem+env(safe-area-inset-bottom))]'
  return (
    <div data-testid="page-bottom-bar" className={cn('fixed inset-x-0 z-30 flex items-center gap-2 border-t border-surface-line bg-surface px-4 pt-3 print:hidden', place, inline, className)}>
      {children}
    </div>
  )
}
