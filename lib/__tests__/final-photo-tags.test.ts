import { finalPhotoTagsFor, finalPhotoTagLabel, REQUIRED_FINAL_PHOTO_TAGS } from '@/lib/final-photo-tags'

const labels = (trade: string | null, roofing = true) => finalPhotoTagsFor(trade, { roofing }).map((t) => t.label)
const ROOF = /slope|flashing|pipe boot/i
const GENERIC = ['Front', 'Back', 'Left Side', 'Right Side', 'Cleanup', 'Other']

describe('final photo tags by trade', () => {
  it('keeps the roofing list as it was', () => {
    expect(labels('roofing')).toEqual(['Front', 'Back', 'Left Side', 'Right Side', 'Slope 1', 'Slope 2', 'Flashing Detail', 'Pipe Boots', 'Cleanup', 'Other'])
  })

  it('offers no roof tags to siding, gutters or windows', () => {
    for (const trade of ['siding', 'gutters', 'windows']) {
      expect(labels(trade).filter((l) => ROOF.test(l))).toEqual([])
      expect(finalPhotoTagsFor(trade, { roofing: true }).map((t) => t.value)).toEqual(expect.arrayContaining([...REQUIRED_FINAL_PHOTO_TAGS]))
    }
  })

  it('gives other and unknown trades the generic tags', () => {
    for (const trade of ['other', 'lawn', 'constructor', null]) expect(labels(trade)).toEqual(GENERIC)
  })

  it('shows no roof tags at a company not priced by the roof', () => {
    expect(labels('roofing', false)).toEqual(GENERIC)
  })

  it('still labels a saved tag its crew is no longer offered', () => {
    expect(finalPhotoTagLabel('pipe_boots')).toBe('Pipe Boots')
    expect(finalPhotoTagLabel('final_slope_1')).toBe('Slope 1')
    expect(finalPhotoTagLabel('final_downspouts')).toBe('Downspouts')
  })
})
