import { bannerSquaresDisplay } from '@/lib/proposals/builder-squares'

describe('bannerSquaresDisplay', () => {
  it('shows total with waste and a detail line', () => {
    expect(bannerSquaresDisplay(18.8, 16)).toEqual({ value: '21.8', withWaste: true, detail: '18.8 measured + 16% waste' })
  })
  it('keeps half percents', () => {
    expect(bannerSquaresDisplay(20, 12.5).detail).toBe('20.0 measured + 12.5% waste')
  })
  it('shows measured squares when waste is 0', () => {
    expect(bannerSquaresDisplay(18.8, 0)).toEqual({ value: '18.8', withWaste: false, detail: null })
  })
  it('shows nothing when there are no squares', () => {
    expect(bannerSquaresDisplay(0, 16)).toEqual({ value: '', withWaste: false, detail: null })
    expect(bannerSquaresDisplay(NaN, NaN).value).toBe('')
  })
})

import { savedProposalWaste } from '@/lib/proposals/builder-squares'

describe('savedProposalWaste / not-chosen / rounding', () => {
  it('uses the saved percent', () => {
    expect(savedProposalWaste({ soldWastePercent: 16, soldSquares: 21.8, measuredSquares: 18.8 })).toBe(16)
  })
  it('derives from saved squares when percent is null', () => {
    expect(savedProposalWaste({ soldWastePercent: null, soldSquares: 20.7, measuredSquares: 18.8 })).toBe(10)
  })
  it('is 0 when nothing is derivable or sold equals measured (never the default)', () => {
    expect(savedProposalWaste({ soldWastePercent: null, soldSquares: 18.8, measuredSquares: 18.8 })).toBe(0)
    expect(savedProposalWaste({ soldWastePercent: null, soldSquares: null, measuredSquares: 18.8 })).toBe(0)
    expect(savedProposalWaste({ soldWastePercent: null, soldSquares: 20, measuredSquares: null })).toBe(0)
  })
  it('shows measured squares until a waste figure is chosen', () => {
    expect(bannerSquaresDisplay(18.8, 10, false)).toEqual({ value: '18.8', withWaste: false, detail: null })
  })
  it('sub-line shows base to 2 decimals so the math reads right', () => {
    expect(bannerSquaresDisplay(18.83, 10).detail).toBe('18.83 measured + 10% waste')
    expect(bannerSquaresDisplay(18.83, 10).value).toBe('20.7')
  })
})
