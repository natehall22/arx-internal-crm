/** @jest-environment jsdom */
import { readFileSync } from 'fs'
import { join } from 'path'
import { render, screen } from '@testing-library/react'

import PriceBookTabs from '@/components/admin/PriceBookTabs'
import OrgBootstrapProvider from '@/components/OrgBootstrapProvider'
import { resetOrgFeaturesCacheForTests } from '@/hooks/useOrgFeatures'
import { BASE_TERMS, INDUSTRY_PROFILES, TERM_KEYS } from '@/lib/industry-profiles'
import { clientOrgProfile, resolveOrgProfile, t } from '@/lib/org-profile'

const read = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8')
const WORD = /adders?\b|add-?ons?\b/i

describe('Price book words (Nathan, 2026-12-02): ARX keeps "Adder(s)", every other company says "Items"', () => {
  it('roofing terms are exactly today’s words', () => {
    expect(BASE_TERMS.addOn).toBe('Adder')
    expect(BASE_TERMS.addOns).toBe('Adders')
    const roof = resolveOrgProfile({})
    expect([t(roof, 'addOn'), t(roof, 'addOns'), t(roof, 'proposalSettings')]).toEqual(['Adder', 'Adders', 'Proposal Settings'])
  })

  it('no other profile has the word anywhere in its terms or Settings text', () => {
    for (const id of ['lawn_landscape', 'exterior_cleaning', 'home_builder'] as const) {
      const p = INDUSTRY_PROFILES[id]
      const terms = { ...BASE_TERMS, ...p.terms }
      expect([id, terms.addOn, terms.addOns]).toEqual([id, 'Item', 'Items'])
      for (const k of TERM_KEYS) expect([id, k, WORD.test(terms[k])]).toEqual([id, k, false])
      for (const v of Object.values(p.settingsText ?? {})) expect([id, WORD.test(v)]).toEqual([id, false])
    }
  })

  it('the price book tab says "Price book & add-ons" for roofing and "Price book" for a lawn company', () => {
    resetOrgFeaturesCacheForTests()
    global.fetch = jest.fn(() => new Promise(() => {})) as never
    const lawn = resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 1 } })
    const { unmount } = render(
      <OrgBootstrapProvider value={{ profile: clientOrgProfile(lawn), features: lawn.features }}>
        <PriceBookTabs active="items" showServicePrices />
      </OrgBootstrapProvider>,
    )
    expect(screen.getByText('Price book')).toBeTruthy()
    expect(screen.queryByText(/add-ons/i)).toBeNull()
    unmount()
    render(<PriceBookTabs active="items" showServicePrices />)
    expect(screen.getByText('Price book & add-ons')).toBeTruthy()
  })

  it('every visible "adder" / "add-on" string on the builder and the price book is either roofing-only or built from the term', () => {
    const roofingOnlyLine = /id: 'items'|rw\(|roofingOr\(|isRoofing|!simple|t\(orgProfile, 'addOns?'\)|\$\{addOn|\{addOn|addOnsLc|addOnLc|label: addOns/
    for (const file of ['app/proposals/builder/page.tsx', 'app/admin/proposals/page.tsx', 'app/admin/pricing/page.tsx', 'components/admin/PriceBookTabs.tsx']) {
      const bad = read(file)
        .split('\n')
        .map((line, i) => ({ line, n: i + 1 }))
        .filter(({ line }) => !/^\s*(\/\/|\/\*|\*|\{\/\*)/.test(line))
        // a string or JSX text, not an identifier, console message or API field
        .filter(({ line }) => /['"`>][^'"`<]*(?<![({.\w-])(adders?|add-?ons?)\b(?![.)\w])/i.test(line))
        .filter(({ line }) => !/console\.(error|log)|type: 'adder'|type=adder|'adders'|adder-description|is_adder|adder_category|'addons'/.test(line))
        .filter(({ line }) => !roofingOnlyLine.test(line))
      expect(bad.map((b) => `${file}:${b.n} ${b.line.trim().slice(0, 120)}`)).toEqual([])
    }
  })

  it('server messages name the item with the company’s word', () => {
    const route = read('app/api/admin/proposals/route.ts')
    expect(route).not.toContain('Failed to create adder')
    expect(route).not.toContain('Failed to update adder')
  })
})
