import { resolveMaterialsAndProducts } from '@/lib/job-contract'



describe('one source for "Materials & products"', () => {
  it('contract only gives the contract text', () => {
    expect(resolveMaterialsAndProducts({ contractText: 'IKO - Summit Grey' })).toBe('IKO - Summit Grey')
  })
  it('ops override wins over review, summary and contract', () => {
    expect(
      resolveMaterialsAndProducts({ override: 'IKO Dynasty - Summit Grey', review: 'R', productSummary: 'S', contractText: 'IKO - Summit Grey' })
    ).toBe('IKO Dynasty - Summit Grey')
  })
  it('review wins over summary and contract', () => {
    expect(resolveMaterialsAndProducts({ review: 'Review text', productSummary: 'S', contractText: 'C' })).toBe('Review text')
  })
  it('nothing gives null', () => {
    expect(resolveMaterialsAndProducts({ override: ' ', review: '', productSummary: null, contractText: undefined })).toBeNull()
  })
})
