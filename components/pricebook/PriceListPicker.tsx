'use client'

import { usePathname, useRouter } from 'next/navigation'

import { Select } from '@/components/ui/field'
import { cn } from '@/lib/cn'

/** Price-book list chooser: the choice lives in the URL (?list=<id>) so Back and refresh keep it. The page itself picks what to show. */
export default function PriceListPicker({ lists, value, className }: { lists: Array<{ id: string; label: string }>; value: string; className?: string }) {
  const router = useRouter()
  const pathname = usePathname()
  return (
    <div className={cn('mb-6 flex max-w-md flex-col gap-1.5', className)}>
      <label htmlFor="pricebook-list" className="text-ui-sm font-semibold text-ink">Price list</label>
      <Select
        id="pricebook-list"
        value={value}
        onChange={(e) => router.replace(`${pathname}?list=${encodeURIComponent(e.target.value)}`)}
      >
        {lists.map((l) => (
          <option key={l.id} value={l.id}>{l.label}</option>
        ))}
      </Select>
    </div>
  )
}
