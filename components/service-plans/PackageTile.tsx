import * as React from 'react'

import { PhotoBanner } from '@/components/ui/photo-banner'
import { Badge } from '@/components/ui'
import { cn } from '@/lib/cn'
import { formatMoney } from '@/lib/format'
import type { PackageTileData } from '@/lib/quotes/package-quote'

/** "$169" / "$169.50": whole dollars without cents, the rest with them. */
export function packageMoney(price: number): string {
  return formatMoney(price, { whole: Number.isInteger(price) })
}

/** "Gold ($169/mo + tax)": the one short name of a package with its price, for titles. */
export function packageTitle(p: Pick<PackageTileData, 'name' | 'price' | 'taxable'>): string {
  return p.price != null ? `${p.name} (${packageMoney(p.price)}/mo${p.taxable ? ' + tax' : ''})` : p.name
}

/**
 * THE package card: photo, name, big $/mo (+ tax), term, description, what's included, then the caller's buttons at the bottom.
 * Settings → Packages (Quote / Edit), the quote builder's Recurring service picker, the New customer sheet and the Customer File's
 * "Quote a package" all draw this one card (data from `packageTileOf`). Render it inside an <li> of a grid; `selected` rings it.
 */
export default function PackageTile({ pkg, selected = false, children }: { pkg: PackageTileData; selected?: boolean; children?: React.ReactNode }) {
  return (
    <div data-testid="package-tile" className={cn('flex h-full flex-col overflow-hidden rounded-ui border bg-surface', selected ? 'border-[#1f2937] ring-2 ring-[#1f2937]' : 'border-surface-line')}>
      {pkg.imageUrl ? <PhotoBanner src={pkg.imageUrl} alt={pkg.name} /> : null}
      <div className="flex flex-1 flex-col gap-1 p-4">
        <p className="break-words text-ui-lg font-semibold text-ink">
          {pkg.name} {!pkg.active ? <Badge>Not offered</Badge> : null}
        </p>
        <p className="text-3xl font-bold text-ink">
          {pkg.price != null ? packageMoney(pkg.price) : 'No price'}
          <span className="text-ui-base font-normal"> /mo{pkg.taxable ? ' + tax' : ''}</span>
        </p>
        <p className="text-ui-sm text-ink">{pkg.termMonths} month term</p>
        {pkg.description ? <p className="break-words text-ui-base text-ink">{pkg.description}</p> : null}
        {pkg.included ? <p className="break-words text-ui-sm font-semibold text-ink">{pkg.included}</p> : null}
        {children ? <div className="mt-auto flex flex-wrap gap-2 pt-3">{children}</div> : null}
      </div>
    </div>
  )
}
