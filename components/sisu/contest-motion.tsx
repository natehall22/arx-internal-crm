'use client'

/**
 * TEMPORARY stand-in for the shared motion pieces landing from branch `feat/role-dashboards-r3`
 * (`components/ui/count-to.tsx` → `CountTo`, `components/ui/use-rank-slide.ts` → `useRankSlide`). Same names and props,
 * NO animation of its own (not a copy): once that branch is on main this file becomes two re-export lines
 *   export { CountTo } from '@/components/ui/count-to'
 *   export { useRankSlide } from '@/components/ui/use-rank-slide'
 * and the contest board counts up / down from the last value seen and slides ranks, with nothing else changed.
 */
import type { RefObject } from 'react'

export function CountTo({ value }: { value: number | null; format?: 'count'; memoryKey?: string; duration?: number; instant?: boolean }) {
  return <>{value === null ? '—' : value.toLocaleString('en-US')}</>
}

export function useRankSlide(_container: RefObject<HTMLElement | null>, _signature: string, _memoryKey?: string): void {}
