import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import ThreadPanel, { startAudienceFor } from '@/components/customer-file/ThreadPanel'
import { setActiveSection } from '@/lib/customer-file/active-section'
import { HARNESS_THREAD } from '@/e2e/fixtures'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn() }), useParams: () => ({}), usePathname: () => '/c/c1/d/d2/overview', useSearchParams: () => new URLSearchParams() }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

const payload = { ...HARNESS_THREAD, defaultAudience: 'team', defaultAudiences: { sales: 'sales', job: 'production', overview: 'team', other: 'team' } }
let calls: string[]

beforeEach(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  if (!globalThis.crypto?.randomUUID) Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => 'client-1' }, configurable: true })
  calls = []
  global.fetch = jest.fn(async (url: string) => {
    calls.push(String(url))
    if (String(url).includes('/messages')) return { ok: true, status: 200, json: async () => payload }
    return { ok: true, status: 200, json: async () => ({ users: [], role: 'owner', fullAccess: true, permissions: [] }) }
  }) as never
})
afterEach(() => act(() => setActiveSection(null)))

const reads = () => calls.filter((c) => c.includes('/messages')).length

describe('notes composer audience follows the section only as a starting value', () => {
  it('startAudienceFor reads the per-place default, else the read default', () => {
    expect(startAudienceFor({ defaultAudience: 'team', defaultAudiences: { sales: 'sales' } }, 'sales')).toBe('sales')
    expect(startAudienceFor({ defaultAudience: 'team' }, 'sales')).toBe('team')
  })

  it('an untouched composer follows the section; a touched one never moves; no thread refetch on a section change', async () => {
    const { container } = render(<ThreadPanel customerId="c1" dealId="d2" variant="page" />)
    await waitFor(() => expect(container.querySelector('select#aud')).not.toBeNull())
    const aud = () => container.querySelector('select#aud') as HTMLSelectElement
    const before = reads()
    act(() => setActiveSection('sales'))
    await waitFor(() => expect(aud().value).toBe('sales'))
    act(() => setActiveSection('job'))
    await waitFor(() => expect(aud().value).toBe('production'))
    // the person picks Team on purpose: scrolling to another section must leave it alone
    fireEvent.change(aud(), { target: { value: 'team' } })
    act(() => setActiveSection('sales'))
    expect(aud().value).toBe('team')
    expect(reads()).toBe(before)
  })

  it('typing locks the audience too', async () => {
    const { container } = render(<ThreadPanel customerId="c1" dealId="d2" variant="page" />)
    await waitFor(() => expect(container.querySelector('select#aud')).not.toBeNull())
    const aud = () => container.querySelector('select#aud') as HTMLSelectElement
    fireEvent.change(container.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement, { target: { value: 'hello' } })
    act(() => setActiveSection('sales'))
    expect(aud().value).toBe('team')
  })
})

describe('an empty Notes card on the Customer File', () => {
  const empty = { ...payload, messages: [], pinned: [], nextBefore: null, writable: ['team'] }
  const serve = (over: Record<string, unknown> = {}) => { global.fetch = jest.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).includes('/messages') ? { ...empty, hiddenSalesCount: 0, ...over } : { users: [] }) })) as never }

  it('keeps the View menu on its one line', async () => {
    serve()
    render(<ThreadPanel customerId="c1" dealId="d2" variant="inline" />)
    await screen.findByRole('button', { name: 'Add a note' })
    expect(screen.getByRole('button', { name: /View/ })).toBeTruthy()
  })

  it.each([['sales history is hidden', { hiddenSalesCount: 3 }], ['there is an older page', { nextBefore: '2026-01-01T00:00:00Z' }]])('is not folded when %s', async (_why, over) => {
    serve(over)
    render(<ThreadPanel customerId="c1" dealId="d2" variant="inline" />)
    expect(await screen.findByLabelText('Message')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull()
  })

  it.each(['inline', 'latest'] as const)('%s: one line with "Add a note", which opens the composer with the cursor in it', async (variant) => {
    serve()
    render(<ThreadPanel customerId="c1" dealId="d2" variant={variant} />)
    const add = await screen.findByRole('button', { name: 'Add a note' })
    expect(screen.queryByLabelText('Message')).toBeNull()
    fireEvent.click(add)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Message')))
  })

  it('the sheet (opened to write) is never folded to a line', async () => {
    serve()
    render(<ThreadPanel customerId="c1" dealId="d2" variant="sheet" />)
    expect(await screen.findByLabelText('Message')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull()
  })
})
