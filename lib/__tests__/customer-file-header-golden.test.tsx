import { act, render } from '@testing-library/react'

import FileHeader from '@/components/customer-file/FileHeader'
import { HARNESS_FILE_CTX } from '@/e2e/fixtures'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn() }), useParams: () => ({ tab: 'overview' }), usePathname: () => '/c/c1/d/d2/overview', useSearchParams: () => new URLSearchParams() }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

beforeEach(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never // desktop width
  // Client pieces ask for the person's permissions; answer "nothing" so the render is the same everywhere.
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ role: 'owner', fullAccess: true, permissions: [] }) })) as never
})

// The roofing (ARX) Customer File header, rendered. Every Customer File layout PR (CF-1..CF-6) moves this snapshot ON PURPOSE:
// the commit message explains the diff, and the text content is asserted separately below so a restyle cannot silently change a word.
const ctx = HARNESS_FILE_CTX as never

describe('Customer File header (roofing)', () => {
  const draw = async () => {
    const r = render(<FileHeader ctx={ctx} canSendForSignature canEditCustomer />)
    await act(async () => { await Promise.resolve() }) // let the permission answer land before looking
    return r
  }

  it('keeps the same words: name, address, job, steps, next step, alert', async () => {
    const { container } = await draw()
    const text = container.textContent ?? ''
    for (const w of ['Ashley Gaines', '1423 Maple Ridge Dr, Concord NC', 'Job 26-0026']) expect(text).toContain(w)
    const steps = Array.from(container.querySelectorAll('ol[aria-label="Progress"] li')).map((li) => li.textContent?.replace('✓ ', ''))
    expect(steps).toEqual(['Lead', 'Inspection', 'Proposal', 'Signed', 'Scheduled Oct 29', 'Next: Installed', 'Paid'])
    expect(text).toContain('Mark installed')
    expect(text).toContain('Dog in back yard. Gate code 4471. Call before arrival.')
  })

  it('markup snapshot', async () => {
    const { container } = await draw()
    expect(container.innerHTML).toMatchSnapshot()
  })
})

describe('deal buttons', () => {
  it('name the job only to someone with the Job section; past three they fold into a picker', () => {
    const jobs = [{ id: 'j1', opportunity_id: 'd2', job_number: '26-0026', status: 'in_progress', sale_amount: 1, scheduled_date: null }]
    const base = { ...HARNESS_FILE_CTX, records: { quotes: [], agreements: [], jobs } }
    const nav = (c: object) => render(<FileHeader ctx={c as never} />).container.querySelector('nav[aria-label="Deals"]')!.textContent
    expect(nav(base)).toContain('Job 26-0026 · In Progress')
    expect(nav({ ...base, viewer: { ...base.viewer, ownerLike: false, jobBoard: true, setterLike: true } })).not.toContain('26-0026')
    expect(nav({ ...base, deals: Array.from({ length: 10 }, (_, i) => ({ ...base.deals[0], id: i ? `x${i}` : 'd2' })) })).toContain('10 deals')
  })
})
