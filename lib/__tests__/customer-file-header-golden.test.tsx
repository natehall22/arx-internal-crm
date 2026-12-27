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

it('two jobs on one deal: the deal button names the job the badge names', () => {
  const at = (n: string, status: string) => ({ id: n, opportunity_id: 'd2', job_number: n, status, sale_amount: 1, scheduled_date: null })
  // Newest first, as the loader returns them.
  const jobs = [at('26-0026', 'in_progress'), at('26-0001', 'collected'), { ...at('16-0009', 'scheduled'), opportunity_id: 'd1' }, { ...at('16-0002', 'collected'), opportunity_id: 'd1' }]
  const { container } = render(<FileHeader ctx={{ ...HARNESS_FILE_CTX, records: { quotes: [], agreements: [], jobs } } as never} />)
  expect(container.querySelector('nav[aria-label="Deals"]')!.textContent).toContain('Job 26-0026')
  expect(container.querySelector('nav[aria-label="Deals"]')!.textContent).not.toContain('26-0001')
  expect(container.querySelector('nav[aria-label="Deals"]')!.textContent).toContain('Job 16-0009')
  expect(container.querySelector('nav[aria-label="Deals"]')!.textContent).not.toContain('16-0002')
})

describe('Owed with no unpaid invoice to open', () => {
  const money = { label: 'Owed', owedCents: 51800, paidCents: 0, totalCents: 51800, closedShortCents: 0, due: '', invoiceId: null, owingJobId: 'j9' }
  const jobs = [{ id: 'j9', opportunity_id: null, job_number: '26-0041', status: 'scheduled', sale_amount: 518, scheduled_date: null }]
  const link = (o: { tabs: string[]; jobBoard: boolean; dealOfJob?: string }) => {
    const ctx = { ...HARNESS_FILE_CTX, tabs: o.tabs, viewer: { ...HARNESS_FILE_CTX.viewer, ownerLike: false, jobBoard: o.jobBoard }, records: { quotes: [], agreements: [], jobs: jobs.map((j) => ({ ...j, opportunity_id: o.dealOfJob ?? null })) } }
    const owed = render(<FileHeader ctx={ctx as never} money={money} />).getByTestId('header-owed')
    expect(owed.textContent).toContain('Owed $518.00')
    return owed.querySelector('a')?.getAttribute('href') ?? null
  }
  it('this deal’s Money section when the owing job is this deal’s', () => {
    expect(link({ tabs: ['overview', 'money'], jobBoard: true, dealOfJob: 'd2' })).toBe('/c/c1/d/d2/money')
  })
  it('the owing job when it is another deal’s: that job, on its own deal', () => {
    expect(link({ tabs: ['overview', 'money'], jobBoard: true, dealOfJob: 'd1' })).toBe('/c/c1/d/d1/job')
  })
  it('the owing job when it has no deal', () => {
    expect(link({ tabs: ['overview', 'money'], jobBoard: true })).toBe('/ops/jobs/j9')
  })
  it('else the job that owes', () => {
    expect(link({ tabs: ['overview', 'sales'], jobBoard: true })).toBe('/ops/jobs/j9')
  })
  it('else plain text (billing without the job board)', () => {
    expect(link({ tabs: ['overview', 'sales'], jobBoard: false })).toBeNull()
  })
})
