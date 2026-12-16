import type { StatTile } from '@/components/ui/stat-tiles'
import { execFileSync } from 'child_process'
import path from 'path'

// Every StatTiles screen remembers its counts under its OWN prefix (components/ui/stat-tiles.tsx `memoryPrefix`): two screens
// sharing one would count from each other's last value. Scanning the call sites keeps a new screen from copying a neighbour's.
const root = path.join(__dirname, '../..')
const sites = execFileSync('git', ['grep', '-n', '<StatTiles', '--', 'app', 'components', ':!app/dev-harness', ':!components/ui/stat-tiles.tsx'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)

describe('StatTiles memoryPrefix', () => {
  it('finds the call sites', () => expect(sites.length).toBeGreaterThanOrEqual(19))
  it('every call site passes a literal memoryPrefix', () => {
    expect(sites.filter((l) => !/memoryPrefix="[a-z][a-z0-9-]*"/.test(l))).toEqual([])
  })
  it('no two screens share a prefix', () => {
    const seen = new Map<string, string>()
    const dup: string[] = []
    for (const l of sites) {
      const p = /memoryPrefix="([^"]+)"/.exec(l)?.[1]
      if (!p) continue
      const file = l.split(':')[0]
      if (seen.has(p) && seen.get(p) !== file) dup.push(`${p}: ${seen.get(p)} and ${file}`)
      seen.set(p, file)
    }
    expect(dup).toEqual([])
  })
})

describe('StatTile money', () => {
  it('a dollars tile cannot carry a raw number (compile-time: tsc fails this file otherwise)', () => {
    // @ts-expect-error money tiles take the formatted text, never a number
    const bad: StatTile = { label: 'Billed', money: true, value: 12400 }
    const ok: StatTile = { label: 'Billed', money: true, value: '$12,400' }
    expect([bad.money, ok.value]).toEqual([true, '$12,400'])
  })
})
