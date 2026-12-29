/** Box tints (lib/company-look.ts): small gray text stays readable on every one, Plain draws none, and each box says its dates. */
import { PEARL_SAGE, TINTS, TINT_ORDER, contrast, lookStyle, plainLookStyle, tintFor, tintRules, tintVars } from '@/lib/company-look'
import { DASHBOARD_CARDS } from '@/lib/dashboard-cards'
import { sayDates } from '@/lib/dashboard-filters'

const NAMES = Object.keys(TINTS)

it('every surface reads at 4.5:1 for small gray text', () => {
  for (const muted of [PEARL_SAGE.muted, '#6b7280']) {
    const vars = tintVars(muted)
    for (const name of NAMES) {
      for (const part of ['a', 'b']) {
        expect(contrast(muted, vars[`--tint-${name}-${part}`])).toBeGreaterThanOrEqual(4.5)
        expect(contrast('#a4b4b2', vars[`--tint-${name}-${part}-dark`])).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
})

it('a company look carries the tints; Plain carries none and a Plain preview clears them', () => {
  expect(lookStyle({ preset: 'pearl_sage' })['--tint-sage-a']).toMatch(/^#/)
  expect(lookStyle({ preset: 'plain' })).toEqual({})
  expect(plainLookStyle()['--tint-sage-a']).toBe('initial')
})

it('a color keeps its meaning', () => {
  expect(tintFor('Collected this week')).toBe('sage')
  expect(tintFor('Unpaid and overdue')).toBe('rose')
  expect(tintFor('Done, not billed yet')).toBe('gold')
  expect(tintFor('Left to collect')).toBe('gold')
  expect(tintFor('Scheduled')).toBe('blue')
  expect(tintFor('Billed this week')).toBe('blue')
  expect(tintFor('In progress')).toBe('eucalyptus')
  expect(tintFor('Unpaid')).toBe('gold')
  expect(tintFor('Balance')).toBe('gold')
  expect(tintFor('Pay plans')).toBeNull()
  expect(tintFor('Win rate')).toBeNull()
})

it('a box with no meaning is never pink or green', () => {
  expect(TINT_ORDER).toEqual(['blue', 'stone'])
})

it('customer, crew and print pages are never tinted', () => {
  for (const [selector] of Object.entries(tintRules()['@media screen'] as Record<string, unknown>)) {
    if (selector.startsWith(':root[data-theme')) continue
    expect(selector).toContain(':not(:has([data-light-only], .crew-skin))')
  }
})

it('with "Each box’s own dates" picked, every box says which dates', () => {
  const kinds: Record<string, string> = { money: 'tile', count: 'tile', percent: 'tile', leaderboard: 'leaderboard', chart: 'chart', list: 'list' }
  // These say their dates in the line under the number or title, drawn from the loaded numbers.
  const inSubline = ['work-distribution', 'my-day', 'operations-pulse', 'financial-performance']
  const silent = DASHBOARD_CARDS.filter((c) => c.source.kind !== 'classic' && c.source.kind !== 'none' && kinds[c.display] && !inSubline.includes(c.key))
    .filter((c) => !/\b(this (week|month)|today|now|(last|next) \d+ (days|months))\b/i.test(c.label))
    .filter((c) => !(sayDates({ kind: kinds[c.display], key: c.key, label: c.label } as never) as { filterNote?: string }).filterNote)
  expect(silent.map((c) => c.key)).toEqual([])
})
