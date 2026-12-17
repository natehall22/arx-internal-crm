'use client'

import { cn } from '@/lib/cn'
import { useRef } from 'react'

import { countPre, useCountMotion } from '@/components/ui/count-to'

/**
 * A bar that fills to `share` (0..1) from empty on every open, and from where it was on a live change (lib/count-motion.ts rules; `money`
 * = drawn full at once on open; reduced motion = drawn full at once). Decorative: the number beside it carries the meaning, so the bar is hidden from screen readers.
 */
export function FillBar({ share, money, className, barClassName }: { share: number; money?: boolean; className?: string; barClassName?: string }) {
  const elRef = useRef<HTMLDivElement>(null)
  const target = Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0))
  const { shown: moving, ready } = useCountMotion(target, { money, elRef })
  const shown = moving ?? target
  return (
    <div ref={elRef} className={cn('h-3 w-full overflow-hidden rounded-full bg-gray-200', countPre(ready, money), className)} aria-hidden="true">
      <div className={cn('h-full rounded-full bg-brand-700', barClassName)} style={{ width: `${Math.max(0, Math.min(1, shown)) * 100}%` }} />
    </div>
  )
}

export default FillBar
