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
