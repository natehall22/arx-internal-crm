import * as React from 'react'

import { categoryColor, hueColor, type CategoryKind, type Hue } from '@/lib/color-code'
import { cn } from '@/lib/cn'

type Props = React.HTMLAttributes<HTMLSpanElement> & {
  kind?: CategoryKind
  slug: string | null | undefined
  list?: ReadonlyArray<{ slug: string }>
  /** Preview a palette color before it is saved (Settings). */
  hue?: Hue
}

/**
 * THE chip for a trade or type of work: neutral pill with a colored dot. A filled tinted pill means a STATUS (StatusPill),
 * so the two never look alike.
 */
export function TradeChip({ kind = 'trade', slug, list, hue, className, children, ...props }: Props) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full border border-surface-line bg-white px-2.5 py-0.5 text-ui-sm font-medium text-ink', className)} {...props}>
      <span aria-hidden="true" data-dot className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: hue ? hueColor(hue) : categoryColor(kind, slug, list).solid }} />
      {children}
    </span>
  )
}

/** The same colored dot alone, where the words do not fit (a board card): name the trade beside it for hover and screen readers. */
export function TradeDot({ slug, list }: Pick<Props, 'slug' | 'list'>) {
  return <span aria-hidden="true" data-dot className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: categoryColor('trade', slug, list).solid }} />
}
