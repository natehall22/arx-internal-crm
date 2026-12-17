import type { StatTile } from '@/components/ui/stat-tiles'

describe('StatTile money', () => {
  it('a dollars tile cannot carry a raw number (compile-time: tsc fails this file otherwise)', () => {
    // @ts-expect-error money tiles take the formatted text, never a number
    const bad: StatTile = { label: 'Billed', money: true, value: 12400 }
    const ok: StatTile = { label: 'Billed', money: true, value: '$12,400' }
    expect([bad.money, ok.value]).toEqual([true, '$12,400'])
  })
})
