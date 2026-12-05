import { act, render } from '@testing-library/react'

import FileHeader from '@/components/customer-file/FileHeader'
import { HARNESS_FILE_CTX } from '@/e2e/fixtures'
import { builderLeadsFile, builderProgressLine, builderStateFrom, developmentsNeedingAgreement, developmentsOf, isBuilderCustomer, lotCountOf, NEW_BUILD_CATEGORY } from '@/lib/builder-customer'
import { developmentAgreementHref } from '@/lib/development-agreements'
import { builderBarOpts, builderLeads, fileBar } from '@/lib/customer-file/bar'
import type { CustomerExtras } from '@/lib/customer-file/customer-extras'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn() }), useParams: () => ({ tab: 'overview' }), usePathname: () => '/c/c1/d/d2/overview', useSearchParams: () => new URLSearchParams() }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

// Nathan's test builder on Precision: category new_build, default category list, no lots yet.
const PRECISION_BUILDER = 'bf452cb6-3e76-4129-9434-135eba1d7916'

const lots = { developments: ['Oak Ridge'], trades: [], canCreateJobs: true, agreements: {}, canSendAgreement: true }
const extras = (properties: Array<{ community: string | null }>, l: CustomerExtras['lots'] = lots) => ({ properties, lots: l }) as unknown as CustomerExtras

const state = (o: { lotCount: number; agreementsToSend?: string[]; canAct?: boolean }) =>
  ({ customerId: 'c1', lots: o.canAct === false ? null : lots, lotCount: o.lotCount, developmentCount: o.lotCount ? 1 : 0, agreementsToSend: o.agreementsToSend ?? [], progressLine: builderProgressLine(o.lotCount, o.lotCount ? 1 : 0, o.canAct !== false) }) as never

describe('isBuilderCustomer (category only)', () => {
  it('the new-build category is a builder', () => expect(isBuilderCustomer({ category: NEW_BUILD_CATEGORY, projectTools: true })).toBe(true))
  it('having lots does NOT make a builder: a homeowner who typed a subdivision keeps the homeowner layout', () => {
    expect(isBuilderCustomer({ category: 'residential', projectTools: true })).toBe(false)
    expect(isBuilderCustomer({ category: null, projectTools: true })).toBe(false)
  })
  it('without property tools nobody is a builder (roofing)', () => expect(isBuilderCustomer({ category: NEW_BUILD_CATEGORY, projectTools: false })).toBe(false))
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
    expect(builderProgressLine(0, 0, false)).toBe('No lots yet.')
    expect(builderProgressLine(1, 1)).toBe('1 lot in 1 development')
    expect(builderProgressLine(12, 2)).toBe('12 lots in 2 developments')
  })
  it('one agreement link for every place that sends it', () => expect(developmentAgreementHref('c1', 'Oak Ridge')).toBe('/signing/new?customerId=c1&development=Oak%20Ridge'))
})

describe('builderStateFrom', () => {
  it(`the Precision test builder (${PRECISION_BUILDER}: new_build, no lots yet) gets the builder layout straight away`, () => {
    const s = builderStateFrom({ customerId: PRECISION_BUILDER, category: 'new_build', projectTools: true, extras: extras([]) })
    expect(s).not.toBeNull()
    expect(s?.lotCount).toBe(0)
    expect(s?.progressLine).toBe('Add this builder’s lots to get started.')
  })
  it('a customer with a lot but no new-build category is not a builder', () => expect(builderStateFrom({ customerId: 'c1', category: null, projectTools: true, extras: extras([{ community: 'Oak Ridge' }]) })).toBeNull())
  it('the customer records could not be read: nothing, not "No lots yet."', () => expect(builderStateFrom({ customerId: 'c1', category: 'new_build', projectTools: true, extras: null })).toBeNull())
  it('no project tools: null even in the new-build category', () => expect(builderStateFrom({ customerId: 'c1', category: 'new_build', projectTools: false, extras: extras([]) })).toBeNull())
  it('a read-only viewer is still a builder (line and chip) but gets no tools', () => {
    const s = builderStateFrom({ customerId: 'c1', category: 'new_build', projectTools: true, extras: extras([{ community: 'Oak Ridge' }], null) })
    expect(s?.lots).toBeNull()
    expect(s?.progressLine).toBe('1 lot in 1 development')
    expect(s?.agreementsToSend).toEqual([])
  })
  it('offers Send agreement only when the viewer may send', () => {
    const props = [{ community: 'Oak Ridge' }]
    expect(builderStateFrom({ customerId: 'c1', category: 'new_build', projectTools: true, extras: extras(props) })?.agreementsToSend).toEqual(['Oak Ridge'])
    expect(builderStateFrom({ customerId: 'c1', category: 'new_build', projectTools: true, extras: extras(props, { ...lots, canSendAgreement: false }) })?.agreementsToSend).toEqual([])
  })
})

describe('bottom bar', () => {
  const c = { tabs: ['overview', 'sales'], next: { label: 'Do the estimate visit', tab: 'sales' } } as never
  it('a builder whose deal has no pipeline drops the homeowner next step but always has the bar', () => {
    expect(fileBar({ tabs: ['overview'], next: null } as never, { builderActions: true, builderLeads: true })).toMatchObject({ next: null, show: true })
    expect(fileBar(c, { builderActions: true, builderLeads: true })).toMatchObject({ next: null, show: true })
  })
  it('a builder whose deal has its own pipeline keeps the next step', () => {
    expect(fileBar(c, { builderActions: true, builderLeads: false })).toMatchObject({ next: { label: 'Do the estimate visit' }, show: true })
  })
  it('without the options nothing changes', () => expect(fileBar(c)).toMatchObject({ next: { label: 'Do the estimate visit' }, show: true }))
  it('a read-only builder has no Add lots, so no bar of its own', () => {
    expect(fileBar({ tabs: ['overview'], next: null } as never, builderBarOpts({ proposalCount: 0, signedContract: false, job: null }, state({ lotCount: 0, canAct: false })))).toMatchObject({ show: false })
  })
  it('a booked or completed appointment also means the deal has its own pipeline', () => {
    expect(builderLeadsFile({ proposalCount: 0, signedContract: false, job: null, hasAppointment: true })).toBe(false)
    expect(builderLeadsFile({ proposalCount: 0, signedContract: false, job: null, hasAppointment: false })).toBe(true)
  })
  it('only a builder who has Add lots leads with the lots path (read-only and field viewers keep the normal next step)', () => {
    const bare = { proposalCount: 0, signedContract: false, job: null }
    expect(builderLeads(bare, state({ lotCount: 0 }))).toBe(true)
    expect(builderLeads(bare, state({ lotCount: 0, canAct: false }))).toBe(false)
    expect(builderLeads(bare, null)).toBe(false)
    const readOnly = builderBarOpts(bare, state({ lotCount: 0, canAct: false }))
    expect(fileBar(c, readOnly)).toMatchObject({ next: { label: 'Do the estimate visit' } })
  })
  it('a deal has its own pipeline once it has a quote, a signed contract or a job', () => {
    expect(builderLeadsFile({ proposalCount: 0, signedContract: false, job: null })).toBe(true)
    expect(builderLeadsFile({ proposalCount: 1, signedContract: false, job: null })).toBe(false)
    expect(builderLeadsFile({ proposalCount: 0, signedContract: true, job: null })).toBe(false)
    expect(builderLeadsFile({ proposalCount: 0, signedContract: false, job: {} })).toBe(false)
  })
})

describe('Customer File header', () => {
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ role: 'owner', fullAccess: true, permissions: [] }) })) as never
  })
  const base = { ...HARNESS_FILE_CTX, viewer: { pricingBarred: false, setterLike: false }, proposalWord: 'Quote' }
  // A deal with nothing of its own yet (no quote, contract or job).
  const bare = { ...base, job: null, proposalCount: 0, signedContract: false, next: { label: 'Do the estimate visit', tab: 'sales' } }
  const draw = async (ctx: object, builder: Parameters<typeof FileHeader>[0]['builder']) => {
    const r = render(<FileHeader ctx={ctx as never} canSendForSignature canEditCustomer builder={builder} />)
    await act(async () => { await Promise.resolve() })
    return r
  }
  const stepsOf = (c: HTMLElement) => Array.from(c.querySelectorAll('ol[aria-label="Progress"] li')).map((li) => li.textContent?.replace('✓ ', ''))

  it('a builder with no pipeline yet sees Add lots, Send agreement, the lot steps and a chip, not the stepper or next step', async () => {
    const { container, getByTestId } = await draw({ ...bare, category: 'new_build' }, state({ lotCount: 3, agreementsToSend: ['Oak Ridge'] }))
    const text = container.textContent ?? ''
    expect(getByTestId('builder-add-lots').textContent).toBe('Add lots')
    expect(getByTestId('builder-send-agreement').getAttribute('href')).toBe('/signing/new?customerId=c1&development=Oak%20Ridge')
    expect(getByTestId('category-chip').textContent).toBe('New build')
    expect(text).toContain('3 lots in 1 development')
    expect(text).toContain('Scheduled → Done → Invoiced → Paid')
    expect(container.querySelector('ol[aria-label="Progress"]')).toBeNull()
    expect(text).not.toContain('Do the estimate visit')
  })
  it('a builder with no lots sees the short empty line', async () => {
    const { container } = await draw({ ...bare, category: 'new_build' }, state({ lotCount: 0 }))
    expect(container.textContent).toContain('Add this builder’s lots to get started.')
    expect(container.querySelector('[data-testid=builder-send-agreement]')).toBeNull()
  })
  it('a builder with a Signed deal still shows that deal’s stepper and "Schedule it ▸", with Add lots beside it', async () => {
    const ctx = { ...base, category: 'new_build', signedContract: true, proposalCount: 1, next: { label: 'Schedule it', tab: 'job' } }
    const { container, getByTestId } = await draw(ctx, state({ lotCount: 3, agreementsToSend: ['Oak Ridge'] }))
    expect(container.textContent).toContain('Schedule it ▸')
    expect(stepsOf(container)).toEqual(['Lead', 'Inspection', 'Proposal', 'Signed', 'Scheduled', 'Installed', 'Paid'])
    expect(getByTestId('builder-add-lots')).toBeTruthy()
    expect(container.querySelector('[data-testid=builder-progress]')).toBeNull()
    expect(getByTestId('category-chip')).toBeTruthy()
  })
  it('a read-only viewer sees the chip but no buttons, and keeps the deal’s normal stepper and next step', async () => {
    const { container } = await draw({ ...bare, category: 'new_build' }, state({ lotCount: 2, canAct: false }))
    expect(container.querySelector('[data-testid=category-chip]')).toBeTruthy()
    expect(container.querySelector('[data-testid=builder-add-lots]')).toBeNull()
    expect(container.textContent).toContain('Do the estimate visit ▸')
    expect(stepsOf(container)).toHaveLength(7)
  })
  it('a pre-quote builder deal with a booked appointment keeps "Do the estimate visit ▸" and its stepper, with Add lots beside it', async () => {
    const { container, getByTestId } = await draw({ ...bare, category: 'new_build', hasAppointment: true }, state({ lotCount: 2 }))
    expect(container.textContent).toContain('Do the estimate visit ▸')
    expect(stepsOf(container)).toHaveLength(7)
    expect(getByTestId('builder-add-lots')).toBeTruthy()
  })
  it('a renamed category shows its own label on the chip', async () => {
    const categories = [{ slug: 'new_build', label: 'Builder', sort: 30, active: true }]
    const { getByTestId } = await draw({ ...bare, category: 'new_build', categories }, state({ lotCount: 1 }))
    expect(getByTestId('category-chip').textContent).toBe('Builder')
  })
  it('a homeowner keeps the stepper and the next step, with no Add lots', async () => {
    const { container } = await draw({ ...base, category: null }, null)
    expect(stepsOf(container)).toEqual(['Lead', 'Inspection', 'Proposal', 'Signed', 'Scheduled', 'Installed', 'Paid'])
    expect(container.textContent).toContain('Mark installed')
    expect(container.querySelector('[data-testid=builder-add-lots]')).toBeNull()
    expect(container.querySelector('[data-testid=category-chip]')).toBeNull()
  })
})
