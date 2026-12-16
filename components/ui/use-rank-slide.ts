'use client'

import { useLayoutEffect, useRef, type RefObject } from 'react'

import { prefersReducedMotion, rankMoves, readMotionMemory, writeMotionMemory } from '@/lib/count-motion'

/**
 * Rank slide: rows marked `data-rank-key` inside `container` glide from their old place to their new one when the order changes
 * (FLIP with the Web Animations API; no layout is changed). Rows are grouped by their parent (each table or list slides on its
 * own). With `memoryKey` the order last seen is remembered, so a rep who moved up since the last visit is seen moving up.
 * With nothing remembered, `startOrder` (one key list per group, e.g. the server's previous ranks, `previousRankOrder`) is the
 * order the rows slide from. Reduced motion = no slide. Pass `signature` = something that changes when the rows change (e.g. the keys joined).
 */
export function useRankSlide(container: RefObject<HTMLElement | null>, signature: string, memoryKey?: string, startOrder?: string[][] | null): void {
  const lastTops = useRef<Map<string, number> | null>(null)
  useLayoutEffect(() => {
    const root = container.current
    if (!root) return
    const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-rank-key]'))
    const groups = new Map<Element, HTMLElement[]>()
    for (const el of rows) { const p = el.parentElement; if (p) groups.set(p, [...(groups.get(p) ?? []), el]) }
    const order = Array.from(groups.values()).map((g) => g.map((el) => el.dataset.rankKey ?? ''))
    const tops = new Map<string, number>()
    const motion = !prefersReducedMotion() && typeof (rows[0] as HTMLElement | undefined)?.animate === 'function'
    let gi = 0
    for (const g of Array.from(groups.values())) {
      const keys = order[gi]
      const remembered = lastTops.current === null ? (memoryKey ? readMotionMemory<string[][]>(memoryKey)?.[gi] ?? null : null) ?? startOrder?.[gi] ?? null : null
      const moves = remembered ? rankMoves(remembered, keys) : null
      g.forEach((el, i) => {
        const key = `${gi}:${keys[i]}`
        const top = el.offsetTop
        tops.set(key, top)
        if (!motion || el.offsetParent === null) return
        let dy = 0
        if (lastTops.current) { const before = lastTops.current.get(key); if (before !== undefined) dy = before - top }
        else if (moves) { const m = moves.get(keys[i]); if (m && g[m.from]) dy = g[m.from].offsetTop - top }
        if (dy !== 0) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], { duration: 500, easing: 'cubic-bezier(.2,.8,.2,1)' })
      })
      gi += 1
    }
    // No rows yet (still loading) is not a first look: the first real rows still slide from what was remembered.
    lastTops.current = rows.length ? tops : null
    if (memoryKey && rows.length) writeMotionMemory(memoryKey, order)
    // `startOrder` is read when the rows change (the signature), never on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [container, signature, memoryKey])
}

export default useRankSlide
