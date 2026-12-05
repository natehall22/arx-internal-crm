import { act, render } from '@testing-library/react'

import FileHeader from '@/components/customer-file/FileHeader'
import { HARNESS_FILE_CTX } from '@/e2e/fixtures'
import { builderProgressLine, builderStateFrom, developmentsNeedingAgreement, developmentsOf, isBuilderCustomer, lotCountOf, NEW_BUILD_CATEGORY } from '@/lib/builder-customer'
import { fileBar } from '@/lib/customer-file/bar'
import type { CustomerExtras } from '@/lib/customer-file/customer-extras'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn() }), useParams: () => ({ tab: 'overview' }), usePathname: () => '/c/c1/d/d2/overview', useSearchParams: () => new URLSearchParams() }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

// Nathan's test builder on Precision: category new_build, default category list, no lots yet.
const PRECISION_BUILDER = 'bf452cb6-3e76-4129-9434-135eba1d7916'

const lots = { developments: ['Oak Ridge'], trades: [], canCreateJobs: true, agreements: {}, canSendAgreement: true }
const extras = (properties: Array<{ community: string | null }>, l: CustomerExtras['lots'] = lots) => ({ properties, lots: l }) as unknown as CustomerExtras

describe('isBuilderCustomer', () => {
  it('new-build category alone is a builder', () => expect(isBuilderCustomer({ category: NEW_BUILD_CATEGORY, lotCount: 0, lotsOn: true })).toBe(true))
  it('any lot alone is a builder', () => expect(isBuilderCustomer({ category: 'residential', lotCount: 1, lotsOn: true })).toBe(true))
  it('no category and no lots is not', () => {
    expect(isBuilderCustomer({ category: null, lotCount: 0, lotsOn: true })).toBe(false)
    expect(isBuilderCustomer({ category: 'residential', lotCount: 0, lotsOn: true })).toBe(false)
  })
  it('lots feature off: nobody is a builder (roofing / no project tools)', () => {
    expect(isBuilderCustomer({ category: NEW_BUILD_CATEGORY, lotCount: 5, lotsOn: false })).toBe(false)
  })
  it('counts only properties with a development', () => {
    expect(lotCountOf([{ community: 'Oak Ridge' }, { community: '  ' }, { community: null }, {}])).toBe(1)
  })
  it('lists distinct developments and the ones with no agreement', () => {
    const props = [{ community: 'Oak Ridge' }, { community: 'oak  ridge ' }, { community: 'Pine Hollow' }]
    expect(developmentsOf(props)).toEqual(['Oak Ridge', 'Pine Hollow'])
    const signed = { state: 'signed' as const, signedYmd: '2026-11-30', requestId: 'r' }
    const sent = { state: 'sent' as const, signedYmd: null, requestId: 'r2' }
    expect(developmentsNeedingAgreement(['Oak Ridge', 'Pine Hollow'], { 'oak ridge': signed })).toEqual(['Pine Hollow'])
    expect(developmentsNeedingAgreement(['Oak Ridge', 'Pine Hollow'], { 'oak ridge': signed, 'pine hollow': sent })).toEqual([])
    expect(developmentsNeedingAgreement(['Oak Ridge'], null)).toEqual(['Oak Ridge'])
  })
  it('progress line', () => {
    expect(builderProgressLine(0, 0)).toBe('Add this builder’s lots to get started.')
    expect(builderProgressLine(1, 1)).toBe('1 lot in 1 development')
    expect(builderProgressLine(12, 2)).toBe('12 lots in 2 developments')
  })
})

describe('builderStateFrom', () => {
  it(`the Precision test builder (${PRECISION_BUILDER}: new_build, no lots yet) gets the builder layout straight away`, () => {
    const s = builderStateFrom(PRECISION_BUILDER, 'new_build', extras([]))
    expect(s).not.toBeNull()
    expect(s?.lotCount).toBe(0)
    expect(s?.progressLine).toBe('Add this builder’s lots to get started.')
  })
  it('a homeowner with no lots is null', () => expect(builderStateFrom('c1', 'residential', extras([]))).toBeNull())
  it('a customer with a lot is a builder whatever the category', () => expect(builderStateFrom('c1', null, extras([{ community: 'Oak Ridge' }]))?.lotCount).toBe(1))
  it('viewers without edit / companies without project tools (lots null) are never builders', () => {
    expect(builderStateFrom('c1', 'new_build', extras([{ community: 'Oak Ridge' }], null))).toBeNull()
    expect(builderStateFrom('c1', 'new_build', null)).toBeNull()
  })
  it('offers Send agreement only when the viewer may send', () => {
    const props = [{ community: 'Oak Ridge' }]
    expect(builderStateFrom('c1', null, extras(props))?.agreementsToSend).toEqual(['Oak Ridge'])
    expect(builderStateFrom('c1', null, extras(props, { ...lots, canSendAgreement: false }))?.agreementsToSend).toEqual([])
  })
})

describe('bottom bar', () => {
  const c = { tabs: ['overview', 'sales'], next: { label: 'Do the estimate visit', tab: 'sales' } } as never
  it('a builder drops the homeowner next step but always has the bar', () => {
    expect(fileBar(c, { builder: true })).toMatchObject({ next: null, show: true })
  })
  it('without the option nothing changes', () => expect(fileBar(c)).toMatchObject({ next: { label: 'Do the estimate visit' }, show: true }))
})

describe('Customer File header', () => {
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ role: 'owner', fullAccess: true, permissions: [] }) })) as never
  })
  const draw = async (builder: Parameters<typeof FileHeader>[0]['builder']) => {
    const r = render(<FileHeader ctx={{ ...HARNESS_FILE_CTX, viewer: { pricingBarred: false, setterLike: false }, proposalWord: 'Quote', category: builder ? 'new_build' : null } as never} canSendForSignature canEditCustomer builder={builder} />)
    await act(async () => { await Promise.resolve() })
    return r
  }
  const state = (lotCount: number, agreementsToSend: string[]) => ({ customerId: 'c1', lots, lotCount, developmentCount: lotCount ? 1 : 0, agreementsToSend, progressLine: builderProgressLine(lotCount, lotCount ? 1 : 0) }) as never

  it('a builder sees Add lots, Send agreement, the lot steps and a category chip, not the homeowner stepper or next step', async () => {
    const { container, getByTestId } = await draw(state(3, ['Oak Ridge']))
    const text = container.textContent ?? ''
    expect(getByTestId('builder-add-lots').textContent).toBe('Add lots')
    expect(getByTestId('builder-send-agreement').getAttribute('href')).toBe('/signing/new?customerId=c1&development=Oak%20Ridge')
    expect(getByTestId('category-chip').textContent).toBe('New build')
    expect(text).toContain('3 lots in 1 development')
    expect(text).toContain('Scheduled → Done → Invoiced → Paid')
    expect(container.querySelector('ol[aria-label="Progress"]')).toBeNull()
    expect(text).not.toContain('Mark installed')
  })
  it('a builder with no lots sees the short empty line', async () => {
    const { container } = await draw(state(0, []))
    expect(container.textContent).toContain('Add this builder’s lots to get started.')
    expect(container.querySelector('[data-testid=builder-send-agreement]')).toBeNull()
  })
  it('a homeowner keeps the stepper and the next step, with no Add lots', async () => {
    const { container } = await draw(null)
    const steps = Array.from(container.querySelectorAll('ol[aria-label="Progress"] li')).map((li) => li.textContent?.replace('✓ ', ''))
    expect(steps).toEqual(['Lead', 'Inspection', 'Proposal', 'Signed', 'Scheduled', 'Installed', 'Paid'])
    expect(container.textContent).toContain('Mark installed')
    expect(container.querySelector('[data-testid=builder-add-lots]')).toBeNull()
    expect(container.querySelector('[data-testid=category-chip]')).toBeNull()
  })
})
