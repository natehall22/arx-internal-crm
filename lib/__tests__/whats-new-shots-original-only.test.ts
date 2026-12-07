import { whatsNewShotsFor, WHATS_NEW_SHOTS } from '@/lib/whats-new-shots'
import { legacyOriginalBrandKit, parseBrandKit, resolveBrandKit } from '@/lib/org-brand-kit'
import { originalBrandKitSeed } from '@/lib/brand-kit-original'

const ARX = '9089d4ad-f46c-405b-9798-6751d45a7051'

describe('/whats-new screenshots go only to the company they were taken in (its brand kit)', () => {
  it('the original company sees its role screenshots (seeded kit and deploy-order fallback)', () => {
    for (const kit of [parseBrandKit(originalBrandKitSeed(ARX), ARX), legacyOriginalBrandKit()]) {
      expect(whatsNewShotsFor('owner', kit.whatsNewShots)).toEqual(WHATS_NEW_SHOTS.owner)
      expect(whatsNewShotsFor('closer', kit.whatsNewShots).length).toBeGreaterThan(0)
    }
  })
  it('another company, an unknown role, or an unreadable org sees none', () => {
    const other = resolveBrandKit({ brand_kit: null, original_brand: false }, '11111111-2222-4333-8444-555555555555').kit
    expect(whatsNewShotsFor('owner', other.whatsNewShots)).toEqual([])
    expect(whatsNewShotsFor(null, true)).toEqual([])
    expect(whatsNewShotsFor('owner', false)).toEqual([])
  })
})
