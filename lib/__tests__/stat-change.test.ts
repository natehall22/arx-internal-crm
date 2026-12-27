import { computeStatChange } from '@/lib/stat-change'

describe('ticker change math', () => {
  it('percent up and down, rounded to whole numbers', () => {
    expect(computeStatChange(112, 100, { vs: 'vs last week' })).toEqual({ dir: 'up', pct: 12, good: true, text: '12% vs last week' })
    expect(computeStatChange(87, 100)).toEqual({ dir: 'down', pct: 13, good: false, text: '13%' })
    expect(computeStatChange(10.6, 10)?.pct).toBe(6)
    expect(computeStatChange(1005, 1000)?.pct).toBe(1) // 0.5 rounds away from flat
  })
  it('unknown previous = no arrow, never a fake 0%', () => {
    expect(computeStatChange(5, null)).toBeNull()
    expect(computeStatChange(5, undefined)).toBeNull()
    expect(computeStatChange(5, NaN)).toBeNull()
    expect(computeStatChange(null, 5)).toBeNull()
  })
  it('zero previous', () => {
    expect(computeStatChange(0, 0)).toEqual({ dir: 'flat', pct: 0, good: null, text: 'no change' })
    expect(computeStatChange(4, 0, { vs: 'vs last week' })).toEqual({ dir: 'up', pct: null, good: true, text: 'up from 0 vs last week' })
    expect(computeStatChange(-4, 0)?.dir).toBe('down')
  })
  it('flat when the change rounds below half a percent', () => {
    expect(computeStatChange(1000, 1001)).toEqual({ dir: 'flat', pct: 0, good: null, text: 'no change' })
    expect(computeStatChange(7, 7)?.dir).toBe('flat')
  })
  it('negative numbers read against the size of the previous value', () => {
    expect(computeStatChange(-50, -100)).toEqual({ dir: 'up', pct: 50, good: true, text: '50%' })
    expect(computeStatChange(-150, -100)).toEqual({ dir: 'down', pct: 50, good: false, text: '50%' })
  })
  it('lowerIsBetter flips good and bad (late invoices), flat stays neutral', () => {
    expect(computeStatChange(12, 10, { lowerIsBetter: true })).toMatchObject({ dir: 'up', good: false })
    expect(computeStatChange(8, 10, { lowerIsBetter: true })).toMatchObject({ dir: 'down', good: true })
    expect(computeStatChange(3, 0, { lowerIsBetter: true })).toMatchObject({ dir: 'up', good: false })
    expect(computeStatChange(10, 10, { lowerIsBetter: true })?.good).toBeNull()
  })
})

describe('flat reads as words', () => {
  it('"no change vs last week", not a dash', () => {
    expect(computeStatChange(5, 5, { vs: 'vs last week' })?.text).toBe('no change vs last week')
  })
})

test('words: the direction written out', () => {
  expect(computeStatChange(112, 100, { vs: 'vs Aug ($100)', words: true })?.text).toBe('Up 12% vs Aug ($100)')
  expect(computeStatChange(88, 100, { words: true })?.text).toBe('Down 12%')
  expect(computeStatChange(100, 100, { words: true })?.text).toBe('No change')
  expect(computeStatChange(5, 0, { vs: 'vs Aug ($0)', words: true })?.text).toBe('Up from 0 vs Aug ($0)')
})
