/** The builder bar shows the one real Total once there is a real price, and the margin bar no longer takes it away. */
import { readFileSync } from 'fs'
import { join } from 'path'
import { hasRealPrice, hasValidItems, stepState } from '@/lib/proposals/builder-total'

const lines = [{ id: 'cap' }]
const q = { lines, simple: false, editing: false, step: 1 }

describe('when the builder bar has a total', () => {
  it('not on measurement lines alone, before a roof type is picked', () => expect(hasRealPrice(q)).toBe(false))
  it('once a roof type line is on the quote', () => expect(hasRealPrice({ ...q, lines: [{ id: 'roofing-t1' }] })).toBe(true))
  it('past the type step, on a saved quote, or on a price-list quote', () => {
    expect(hasRealPrice({ ...q, step: 4 })).toBe(true)
    expect(hasRealPrice({ ...q, editing: true })).toBe(true)
    expect(hasRealPrice({ ...q, simple: true })).toBe(true)
    expect(hasRealPrice({ ...q, lines: [], simple: true })).toBe(false)
  })
  it('stays once shown, and does not depend on the margin bar or the step', () => {
    const page = readFileSync(join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8')
    expect(page).toContain('if (priceReady) setPriced(true)')
    expect(page).toContain('data-testid="builder-total"')
  })
})

describe('which steps are done', () => {
  const line = { quantity: 1, unit_price: 50, unit: 'each' }
  it('valid items: a priced line with an amount, or a priced recurring service', () => {
    expect(hasValidItems([], [])).toBe(false)
    expect(hasValidItems([{ ...line, unit_price: 0 }, { ...line, quantity: 0 }, { ...line, auto_kind: 'small_order' }, { ...line, unit: 'percent' }], [{ unit_price: 0 }])).toBe(false)
    expect(hasValidItems([line], [])).toBe(true)
    expect(hasValidItems([], [{ unit_price: 45 }])).toBe(true)
  })
  const q = { step: 6, reached: 6, customer: true, type: true, items: true }
  it('current, done, not done; empty items are never done; going back keeps what is finished', () => {
    expect([1, 5, 6].map((n) => stepState(n, q))).toEqual(['done', 'done', 'current'])
    expect([1, 5, 6].map((n) => stepState(n, { ...q, items: false }))).toEqual(['done', 'not done', 'current'])
    expect([1, 5, 6].map((n) => stepState(n, { ...q, step: 1 }))).toEqual(['current', 'done', 'not done'])
    expect(stepState(5, { ...q, step: 1, reached: 1 })).toBe('not done')
    expect(stepState(1, { ...q, customer: false })).toBe('not done')
    expect(stepState(3, { ...q, type: false })).toBe('not done')
  })
})
