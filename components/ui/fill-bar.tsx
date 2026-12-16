'use client'

import { cn } from '@/lib/cn'
import { useCountTo } from '@/components/ui/count-to'

/**
 * A bar that fills to `share` (0..1) from where it last was (lib/count-motion.ts rules: remembered per `memoryKey`, reduced
 * motion = drawn full at once). Decorative: the number beside it carries the meaning, so the bar is hidden from screen readers.
 */
export function FillBar({ share, memoryKey, className, barClassName }: { share: number; memoryKey?: string; className?: string; barClassName?: string }) {
  const target = Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0))
  const shown = useCountTo(target, { memoryKey }) ?? target
  return (
    <div className={cn('h-3 w-full overflow-hidden rounded-full bg-gray-200', className)} aria-hidden="true">
      <div className={cn('h-full rounded-full bg-brand-700', barClassName)} style={{ width: `${Math.max(0, Math.min(1, shown)) * 100}%` }} />
    </div>
  )
}

export default FillBar
