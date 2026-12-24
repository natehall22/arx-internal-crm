/** The builder bar shows the one real Total once there is a real price, and the margin bar no longer takes it away. */
import { readFileSync } from 'fs'
import { join } from 'path'
import { hasRealPrice } from '@/lib/proposals/builder-total'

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
    expect(page).toContain('{priced || priceReady ? (')
    expect(page).toContain('data-testid="builder-total"')
  })
})
