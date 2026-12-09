import {
  contractAddOnLines,
  contractProductText,
  stripDollarAmounts,
  type JobSignedContract,
} from '@/lib/job-contract'
import { formatAddOns } from '@/lib/job-run-sheet'

const contract = (patch: Partial<JobSignedContract>): JobSignedContract => ({
  id: 'c1',
  signedAt: null,
  agreementType: 'installation',
  pdfUrl: null,
  shingle: null,
  shingleLabel: 'Shingle & color',
  scopeOther: null,
  additionalProducts: null,
  exclusions: null,
  notes: null,
  ...patch,
})

describe('contract → sheet fields', () => {
  it('uses the signed product line (26-0046: only the contract had it)', () => {
    expect(contractProductText([contract({ shingle: 'IKO Harvard Slate' })])).toBe('IKO Harvard Slate')
  })

  it('joins distinct products when a split deal has two contracts', () => {
    const text = contractProductText([
      contract({ shingle: 'IKO Dual Black' }),
      contract({ id: 'c2', shingle: 'iko dual black' }),
      contract({ id: 'c3', shingle: 'Black 6" gutters' }),
    ])
    expect(text).toBe('IKO Dual Black\nBlack 6" gutters')
  })

  it('adds contract extras the proposal never listed', () => {
    expect(
      contractAddOnLines([contract({ additionalProducts: 'Remove/Re-Install 46 Solar Panels' })], ['Premier Pricing'])
    ).toEqual(['Remove/Re-Install 46 Solar Panels'])
  })

  it('skips an extra a proposal adder already covers', () => {
    expect(contractAddOnLines([contract({ additionalProducts: 'Gutters' })], ['Seamless Gutters'])).toEqual([])
  })

  it('keeps a multi-item extra even when one item is a sold adder', () => {
    expect(
      contractAddOnLines(
        [contract({ additionalProducts: 'Seamless Gutters, Remove/Re-Install 46 Solar Panels' })],
        ['Seamless Gutters']
      )
    ).toEqual(['Seamless Gutters, Remove/Re-Install 46 Solar Panels'])
  })

  it('never prints a price from the contract', () => {
    expect(contractAddOnLines([contract({ additionalProducts: 'Tree trimming - $450' })], [])).toEqual(['Tree trimming'])
    expect(stripDollarAmounts('Adding gutters: $1,395.20')).toBe('Adding gutters')
  })
})

describe('formatAddOns', () => {
  it('drops the Premier Pricing tier — it is an each-unit adder, not install work', () => {
    const text = formatAddOns(
      [
        { name: 'Premier Pricing', quantity: 5, unit: 'each', is_adder: true },
        { name: '2 Story +', quantity: 3, unit: 'percent', is_adder: true },
        { name: '4 x 8 OSB', quantity: 8, unit: 'each', is_adder: true },
      ],
      [contract({ additionalProducts: 'Remove/Re-Install 46 Solar Panels' })]
    )
    expect(text).toBe('4 x 8 OSB — 8 ea\nRemove/Re-Install 46 Solar Panels')
  })
})

describe('formatAddOns: labor adders', () => {
  const rows = [
    { name: 'General Labor', quantity: 20, unit: 'each', is_adder: true, is_labor: true },
    { name: '4 x 8 OSB', quantity: 8, unit: 'each', is_adder: true, is_labor: false },
    { name: 'Gate repair', quantity: 1, unit: 'each', is_adder: true },
    { name: 'Premier Pricing', quantity: 5, unit: 'each', is_adder: true, is_labor: false },
    { name: '2 Story +', quantity: 3, unit: 'percent', is_adder: true, is_labor: false },
  ]
  it('hides a labor adder, keeps a non-labor adder and one with no price book link, and still hides pricing and percent adders', () => {
    expect(formatAddOns(rows, [])).toBe('4 x 8 OSB — 8 ea\nGate repair — 1 ea')
  })
  it('does not echo a labor adder back from the contract text', () => {
    expect(formatAddOns(rows, [contract({ additionalProducts: 'General Labor' })])).toBe('4 x 8 OSB — 8 ea\nGate repair — 1 ea')
  })
})

describe('sale description uses the one shingle value', () => {
  const { buildOrderFormContractSaleDescription } = jest.requireActual('@/lib/admin-sale-email')
  it('color wins over the legacy product; legacy is the fallback', () => {
    expect(buildOrderFormContractSaleDescription({ roof_color: 'IKO Dynasty — Blackstone', roofing_material: 'Shingles', scope_roof_replacement: true })).toBe('IKO Dynasty — Blackstone — Roof replacement')
    expect(buildOrderFormContractSaleDescription({ roofing_material: 'IKO Cambridge', scope_roof_replacement: true })).toBe('IKO Cambridge — Roof replacement')
  })
})
