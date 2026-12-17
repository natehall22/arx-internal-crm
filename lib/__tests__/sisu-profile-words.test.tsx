/** @jest-environment node */
// Sisu in the company's words (2026-12-16): a lawn company that knocks doors reads "Field reps", "Salespeople" and its own
// appointment word; roofing keeps "Setters", "Closers" and "Inspections Set" byte for byte.
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/sisu',
  useSearchParams: () => new URLSearchParams(),
}))

import IncentivesClient, { RepProfileModal, SisuProfileContext, badgeCriteriaHint, sisuWords } from '@/app/sisu/IncentivesClient'
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'
import { HARNESS_INCENTIVES } from '@/e2e/fixtures'

const roof = clientOrgProfile(resolveOrgProfile({}))
const lawn = clientOrgProfile(resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 7 } }))
// Heat names are company data, not screen words: leave them out so only the screen's own words are checked.
const props = { ...HARNESS_INCENTIVES, activeSpiffs: [], approvedBonuses: [] } as unknown as React.ComponentProps<typeof IncentivesClient>
const draw = (extra: Partial<React.ComponentProps<typeof IncentivesClient>>) =>
  renderToStaticMarkup(<MotionMemoryProvider userId="u1" initial={{}}><IncentivesClient {...props} {...extra} /></MotionMemoryProvider>).replace(/<[^>]+>/g, ' ')

describe('Sisu words', () => {
  it('lane names, rank chip and appointment words follow the profile', () => {
    expect(['setters', 'closers'].map(sisuWords(roof).lane)).toEqual(['Setters', 'Closers'])
    expect(['setters', 'closers'].map(sisuWords(lawn).lane)).toEqual(['Field reps', 'Salespeople'])
    expect(sisuWords(roof)).toMatchObject({ inspectionsSet: 'Inspections Set', inspections: 'inspections' })
    expect(sisuWords(lawn)).toMatchObject({ inspectionsSet: 'Estimate visits set', inspections: 'estimate visits' })
    expect(sisuWords(null).lane('setters')).toBe('Setters') // no profile = roofing
  })
  it('rendered as lawn: no inspection, setter or closer words (field rep and salesperson views)', () => {
    for (const isSetterLike of [true, false]) {
      const text = draw({ orgProfile: lawn, isSetterLike })
      expect(text).toContain('Estimate visits set')
      expect(text).not.toMatch(/inspection|setters?\b|closers?\b/i)
    }
  })
  it('rendered as roofing (and with no profile at all): unchanged words', () => {
    for (const orgProfile of [roof, undefined]) {
      const text = draw({ orgProfile, isSetterLike: true })
      expect(text).toContain('Inspections Set')
      expect(draw({ orgProfile, isSetterLike: false })).toContain('Inspections Set')
    }
  })
  it('rep profile sheet and first-badge hint use the profile word (review lows, 2026-12-17)', () => {
    const entry = { user_id: 'u9', full_name: 'Jordan Rivera', role: 'canvasser', primary_metric: 4, doors_knocked: 120, rank: 1, badge_count: 0 }
    const sheet = (p: typeof lawn | null) =>
      renderToStaticMarkup(<MotionMemoryProvider userId="u1" initial={{}}><SisuProfileContext.Provider value={p}><RepProfileModal entry={entry as never} onClose={() => undefined} /></SisuProfileContext.Provider></MotionMemoryProvider>).replace(/<[^>]+>/g, ' ')
    expect(sheet(lawn)).toContain('Estimate visits')
    expect(sheet(lawn)).not.toMatch(/inspection/i)
    expect(sheet(roof)).toContain('Inspections')
    expect(sheet(null)).toContain('Inspections')
    const first = { criteria_type: 'first_inspection_set', criteria_value: null } as never
    expect(badgeCriteriaHint(first, sisuWords(lawn))).toBe('1 estimate visit')
    expect(badgeCriteriaHint(first, sisuWords(roof))).toBe('1 inspection')
    expect(badgeCriteriaHint(first)).toBe('1 inspection')
  })
})
