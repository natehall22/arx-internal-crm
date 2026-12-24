/**
 * Every Needs you row type has a target and a rule that clears its ring (lib/needs-target.ts): a new queue, strip count or
 * row cannot ship without one.
 */
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

import { ROW_TARGETS, aimRow, rowTarget, rowType, spotsOfHref } from '@/lib/needs-target'

const root = join(__dirname, '../..')
const sources = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((n) => {
  const p = join(dir, n)
  if (n === '__tests__') return []
  return statSync(join(root, p)).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : []
})

/** Queue ids as the loaders write them. */
function queueIds(): string[] {
  const found = new Set<string>()
  for (const file of sources('lib')) {
    const text = readFileSync(join(root, file), 'utf8')
    // Only files that build Today queues.
    if (!/\bQueue\b/.test(text) || !/count/.test(text)) continue
    for (const m of Array.from(text.matchAll(/(?:apptQueue|jobQueue|loadFailedQueue)\('([a-z0-9-]+)'/g))) found.add(m[1])
    // A queue is an id and a title followed by its count (an item inside a queue has no count).
    for (const m of Array.from(text.matchAll(/\bid: '([a-z]+(?:-[a-z]+)+)',\s*title(?::[^\n]*?)?,\s*count\b/g))) found.add(m[1])
  }
  return Array.from(found)
}

describe('every Needs you row has a target and a clearing rule', () => {
  it('every queue a loader builds', () => {
    const ids = queueIds()
    expect(ids.length).toBeGreaterThan(20)
    expect(ids.filter((id) => !ROW_TARGETS[id])).toEqual([])
  })

  it('every strip count and every row the list makes itself', () => {
    const list = readFileSync(join(root, 'lib/needs-you-strip.ts'), 'utf8')
    const strip = Array.from(list.matchAll(/add\('([a-z-]+)'|key: '(rig-check)'/g)).map((m) => `count:${m[1] ?? m[2]}`)
    expect(strip.length).toBeGreaterThanOrEqual(8)
    expect(strip.filter((k) => !ROW_TARGETS[k])).toEqual([])
    for (const key of ['job:x', 'appointment:x', 'plan:no_plan:rep', 'ended-plans', 'waiting:x', 'signature:x', 'lots:Oak Ridge', 'failed:x']) expect(rowTarget(key)).toBeDefined()
  })

  it('a row with no spot says why and is never aimed', () => {
    for (const [type, t] of Object.entries(ROW_TARGETS)) {
      if (t.kind !== 'none') continue
      expect(t.why.length).toBeGreaterThan(10)
      expect(aimRow(type.startsWith('count:') ? type : `${type}:1`, '/x')).toBe('/x')
    }
  })

  it('aims a link at its spot and reads it back', () => {
    const href = aimRow('skipped-visits:v1', '/ops/schedule?view=visits', { day: '2026-12-21' })
    expect(href.startsWith('/ops/schedule?view=visits&from=2026-12-21&fix=row&row=skipped-visits%3Av1&')).toBe(true)
    expect(spotsOfHref(href)).toEqual(['visit:v1'])
    expect(spotsOfHref(aimRow('plan:no_plan:rep', '/admin/comp-plans', { spots: ['user:a', 'user:b'] }))).toEqual(['user:a', 'user:b'])
    expect(aimRow('quickbooks-reconnect:reconnect', '/admin/s/payments#quickbooks')).toMatch(/\?fix=row.*at=quickbooks#quickbooks$/)
    expect(spotsOfHref(aimRow('lots:Oak Ridge', '/ops/developments?development=Oak%20Ridge'))).toEqual(['lots:Oak_Ridge'])
    expect(rowType('count:pay-approvals')).toBe('count:pay-approvals')
  })
})
