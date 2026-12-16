/** @jest-environment node */
import { canonicalDevelopment } from '@/lib/developments-db'
import { hasPlaceholderLotAddress, lotsToast, parseLots, placeholderLotAddress } from '@/lib/lots'
import { cleanPropertyInput, developmentKey, lotLabel } from '@/lib/properties'

describe('lotLabel', () => {
  it('shows "Lot 14 · Oak Ridge", either half alone, and nothing for a normal property', () => {
    expect(lotLabel({ community: 'Oak Ridge', lot: '14' })).toBe('Lot 14 · Oak Ridge')
    expect(lotLabel({ community: 'Oak Ridge', lot: null })).toBe('Oak Ridge')
    expect(lotLabel({ community: null, lot: '14' })).toBe('Lot 14')
    expect(lotLabel({ community: 'Oak Ridge', lot: 'Lot 14' })).toBe('Lot 14 · Oak Ridge')
    expect(lotLabel({ community: 'Oak Ridge', lot: '#14' })).toBe('#14 · Oak Ridge')
    expect(lotLabel({ community: null, lot: null })).toBeNull()
    expect(lotLabel(null)).toBeNull()
  })
})

describe('development names', () => {
  it('"Oak Ridge" and "oak  ridge " are one development', () => {
    expect(developmentKey('Oak Ridge')).toBe(developmentKey(' oak   ridge '))
    expect(canonicalDevelopment(' oak  ridge ', [{ name: 'Oak Ridge', key: 'oak ridge' }])).toBe('Oak Ridge')
    expect(canonicalDevelopment('  New   Place ', [{ name: 'Oak Ridge', key: 'oak ridge' }])).toBe('New Place')
    expect(canonicalDevelopment('   ', [])).toBeNull()
  })
  it('a property accepts a development and lot, with length limits', () => {
    const ok = cleanPropertyInput({ address_line1: '1 A St', community: 'Oak Ridge', lot: '14' }, 'create')
    expect(ok.ok && ok.value).toMatchObject({ community: 'Oak Ridge', lot: '14' })
    expect(cleanPropertyInput({ address_line1: '1 A St', lot: 'x'.repeat(41) }, 'create').ok).toBe(false)
    const clear = cleanPropertyInput({ community: '' }, 'edit')
    expect(clear.ok && clear.value).toEqual({ community: null })
  })
})

describe('parseLots', () => {
  it('lot numbers alone, one per line', () => {
    expect(parseLots('1\n2\n3').rows.map((r) => r.lot)).toEqual(['1', '2', '3'])
  })
  it('positional columns: lot, address, city, state, zip (commas or tabs)', () => {
    const r = parseLots('1, 120 Oak Ridge Dr, Concord, NC, 28027\n2\t124 Oak Ridge Dr').rows
    expect(r[0]).toEqual({ lot: '1', address: '120 Oak Ridge Dr', city: 'Concord', state: 'NC', zip: '28027' })
    expect(r[1]).toMatchObject({ lot: '2', address: '124 Oak Ridge Dr' })
  })
  it('a header row in any column order, quoted addresses with commas', () => {
    const r = parseLots('Address,Lot #,City\n"12 Oak St, Unit 2",14,Concord').rows
    expect(r).toEqual([{ lot: '14', address: '12 Oak St, Unit 2', city: 'Concord', state: '', zip: '' }])
  })
  it('reports blank lot numbers and duplicates, keeps the first duplicate', () => {
    const p = parseLots('1, A\n, B\n1, C')
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0].address).toBe('A')
    expect(p.problems).toHaveLength(2)
  })
  it('caps the list', () => {
    const big = Array.from({ length: 1005 }, (_, i) => String(i + 1)).join('\n')
    const p = parseLots(big)
    expect(p.rows).toHaveLength(1000)
    expect(p.problems.join(' ')).toMatch(/first 1000/)
  })
  it('placeholder address is unique per development', () => {
    expect(placeholderLotAddress('14', 'Oak Ridge')).toBe('Lot 14, Oak Ridge')
    expect(placeholderLotAddress('Lot 14', 'Oak Ridge')).toBe('Lot 14, Oak Ridge')
  })
})

describe('lotsToast', () => {
  const z = { added: 0, existed: 0, jobsCreated: 0, jobsSkipped: 0 }
  it('says what really happened, with every non-zero count', () => {
    expect(lotsToast({ ...z, added: 4, jobsCreated: 4 }, 'Oak Ridge')).toBe('4 lots added to Oak Ridge and 4 jobs')
    expect(lotsToast({ ...z, added: 1, existed: 3, jobsSkipped: 2 }, 'Oak Ridge')).toBe('1 lot added to Oak Ridge, 3 were already on file, 2 already had a job')
    expect(lotsToast({ ...z, existed: 3, jobsCreated: 2 }, 'Oak Ridge')).toBe('2 jobs made for existing lots in Oak Ridge, 3 were already on file')
    expect(lotsToast({ ...z, existed: 1 }, 'Oak Ridge')).toBe('No new lots added to Oak Ridge, 1 was already on file')
  })
})

describe('hasPlaceholderLotAddress (the made-up "Lot N, Development" street line)', () => {
  it('is true for the address Add lots writes, in any spelling of the lot', () => {
    expect(hasPlaceholderLotAddress({ community: 'Oak Ridge', lot: '14', address_text: placeholderLotAddress('14', 'Oak Ridge') })).toBe(true)
    expect(hasPlaceholderLotAddress({ community: 'Oak Ridge', lot: 'Lot 14', address_text: 'lot 14,  oak ridge' })).toBe(true)
  })
  it('is false for a real street address, or a property that is not a lot', () => {
    expect(hasPlaceholderLotAddress({ community: 'Oak Ridge', lot: '14', address_text: '120 Oak Ridge Dr, Concord, NC' })).toBe(false)
    expect(hasPlaceholderLotAddress({ community: null, lot: null, address_text: 'Lot 14, Oak Ridge' })).toBe(false)
  })
})
