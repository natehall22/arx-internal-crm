/** @jest-environment node */
/** Box tints (lib/company-look.ts): small gray text stays readable on every one, Plain draws none, and each box says its dates. */
import { PEARL_SAGE, TINTS, TINT_ORDER, contrast, lookStyle, plainLookStyle, tintFor, tintRules, tintVars } from '@/lib/company-look'
import { DASHBOARD_CARDS } from '@/lib/dashboard-cards'
import { sayDates } from '@/lib/dashboard-filters'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LateWords } from '@/components/ui/late-words'
import { StatTiles } from '@/components/ui/stat-tiles'
import { PanelFact } from '@/components/ui/side-panel'
import { JobProgressNext } from '@/components/job/JobSections'
import { NeedsYouStrip } from '@/components/today/NeedsYouStrip'

const NAMES = Object.entries(TINTS).filter(([, t]) => 'light' in t).map(([n]) => n)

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
  expect(tintFor('Unpaid and overdue')).toBe('gold')
  expect(tintFor('Overdue')).toBe('rose')
  expect(tintFor('Visits done')).toBe('sage')
  expect(tintFor('Sold')).toBe('blue')
  expect(tintFor('Revenue by month')).toBe('blue')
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

it('only the late part of a line is marked, and never "0 overdue"', () => {
  const late = (text: string) => renderToStaticMarkup(createElement(LateWords, { text })).match(/data-late="true">([^<]*)/)?.[1] ?? null
  expect(late('9 unpaid · 3 overdue')).toBe('3 overdue')
  expect(late('Overdue · Mon, Nov 30')).toBe('Overdue')
  expect(late('9 unpaid · 0 overdue')).toBeNull()
  expect(late('10 overdue')).toBe('10 overdue')
  expect(late('0 days late')).toBeNull()
})

// The color a box really ends up with: name, tone and number together.
const tileColor = (tile: Record<string, unknown>) => renderToStaticMarkup(createElement(StatTiles, { tiles: [tile as never] })).match(/data-tint="([a-z]+)"/)?.[1]
const factColor = (label: string) => renderToStaticMarkup(createElement(PanelFact, { label } as Parameters<typeof PanelFact>[0], 'x')).match(/data-tint="([a-z]+)"/)?.[1]
it.each([
  ['a negative margin', { label: 'Margin', value: '-4.2%', tone: 'bad' }, 'rose'],
  ['a negative margin with no tone', { label: 'Margin after commission', value: '-4.2%' }, 'rose'],
  ['a fine margin', { label: 'Margin', value: '23.7%', tone: 'good' }, 'stone'],
  ['profit below goal', { label: 'Profit', value: '$120', tone: 'warn' }, 'gold'],
  ['approved, not paid', { label: 'Approved, not paid', value: '$900' }, 'gold'],
  ['nothing overdue', { label: 'Overdue', value: '$0', tone: 'bad' }, 'stone'],
  ['nothing needs you', { label: 'Needs you', value: 0 }, 'stone'],
  ['a failed read', { label: 'Overdue', value: null }, 'stone'],
  ['needs scheduling', { label: 'Needs scheduling', value: 3, tone: 'warn' }, 'gold'],
  ['no crew yet', { label: 'No crew yet', value: 2, tone: 'warn' }, 'gold'],
  ['unpaid, part of it late', { label: 'Unpaid and overdue', value: '$6,980' }, 'gold'],
  ['visits done', { label: 'Visits done', value: 4 }, 'sage'],
])('%s', (_name, tile, color) => expect(tileColor(tile)).toBe(color))

it('a word inside another word means nothing', () => {
  expect(factColor('Plate')).toBe('stone')
  expect(factColor('Updated')).toBe('stone')
  expect(factColor('Price')).toBe('stone')
  expect(factColor('Balance · 5 days late')).toBe('rose')
  expect(tintFor('Template')).toBeNull()
})

it('Today with nothing to do is not pink', () => {
  const html = renderToStaticMarkup(createElement(NeedsYouStrip, { list: { rows: [], more: [], upcoming: [], total: 0, beyond: {}, hiddenOldAppointments: 0 } as never, quiet: {} }))
  expect(html).not.toContain('data-tint="rose"')
})

it('accent and red text read at 4.5:1 on every tint, whatever the company color', () => {
  const looks = [{ preset: 'pearl_sage' }, { preset: 'precision' }, { preset: 'arx_charcoal' }, { preset: 'cream_gold' }, { preset: 'navy_gold' }, { preset: 'custom', primary: '#152238', accent: '#ffff00', card: '#f7f3e8' }] as const
  for (const look of looks) {
    const style = lookStyle(look as never)
    const red = look.preset === 'pearl_sage' ? PEARL_SAGE.red : '#b42318'
    for (const name of NAMES) for (const part of ['a', 'b']) {
      for (const ink of [style['--theme-accent-ink'], red]) expect(contrast(ink, style[`--tint-${name}-${part}`])).toBeGreaterThanOrEqual(4.5)
      for (const ink of [style['--theme-accent-ink-dark'], '#e5bb78', '#fca5a5', '#f09e9a']) expect(contrast(ink, style[`--tint-${name}-${part}-dark`])).toBeGreaterThanOrEqual(4.5)
    }
  }
})

it('a light box inside a dark page keeps light tints and takes no color by itself', () => {
  const rules = tintRules()['@media screen'] as Record<string, Record<string, string>>
  expect(rules[':root[data-theme="dark"][data-look="themed"] .keep-light']['--tint-blue-a']).toBe(`${TINTS.blue.light[0]} !important`)
  expect(Object.keys(rules).some((s) => s.includes('.keep-light *'))).toBe(true)
})

it('the Completed step is green once the job is complete; Collected stays its own step', () => {
  const bars = (status: string) => Array.from(renderToStaticMarkup(createElement(JobProgressNext, { status, materialsStep: false, next: null })).matchAll(/block h-2 rounded-full (bg-[a-z0-9-]+)/g)).map((m) => m[1])
  expect(bars('complete')).toEqual(['bg-green-700', 'bg-green-700', 'bg-green-700', 'bg-green-700', 'bg-surface-line'])
  expect(bars('in_progress')[2]).toBe('bg-brand-700')
  const lot = (index: number) => Array.from(renderToStaticMarkup(createElement(JobProgressNext, { status: 'complete', materialsStep: false, next: null, stages: { labels: ['Scheduled', 'Done', 'Paid'], index } })).matchAll(/block h-2 rounded-full (bg-[a-z0-9-]+)/g)).map((m) => m[1])
  expect(lot(2)[2]).toBe('bg-green-700')
  expect(lot(1)[1]).toBe('bg-brand-700')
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
