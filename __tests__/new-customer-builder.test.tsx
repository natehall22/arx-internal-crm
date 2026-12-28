import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import NewCustomerPlan from '@/components/service-plans/NewCustomerPlan'

const push = jest.fn()
let projectTools = true
let canAdd: boolean | null = null
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }))
jest.mock('@/hooks/useOrgFeatures', () => ({
  useOrgFeatures: () => ({ quoteApproval: true, servicePlans: true, squaresPricing: false, projectTools }),
  useOrgProfile: () => ({ hiddenLeadSources: [] }),
  useCanAddCustomer: () => canAdd,
}))
jest.mock('@/hooks/useOrgCategories', () => ({
  useOrgCategories: () => [
    { slug: 'residential', label: 'Residential', sort: 1, active: true },
    { slug: 'new_build', label: 'Builder', sort: 2, active: true },
  ],
}))
jest.mock('@/components/AddressAutocomplete', () => ({ __esModule: true, default: ({ value, onChange, ...r }: { value: string; onChange: (v: string) => void }) => <input aria-label="Street address" id={(r as { id?: string }).id} value={value} onChange={(e) => onChange(e.target.value)} /> }))

let customerCalls: Array<Record<string, unknown>> = []
let release: (() => void) | null = null

beforeEach(() => {
  push.mockReset()
  projectTools = true
  canAdd = null
  customerCalls = []
  release = null
  global.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (url === '/api/customers' && init?.method === 'POST') {
      customerCalls.push(JSON.parse(String(init.body)))
      await new Promise<void>((r) => { release = r })
      return { ok: true, json: async () => ({ customerId: 'cust-b', name: 'D.R. Horton', matchedExisting: false }) }
    }
    if (url === '/api/leads' && init?.method === 'POST') return { ok: true, json: async () => ({ lead_id: 'lead-1' }) }
    if (url.startsWith('/api/service-plans')) return { ok: true, json: async () => ({ prices: true, properties: [], trades: [], crews: [], people: [], templates: [] }) }
    if (url === '/api/quote-packages') return { ok: true, json: async () => ({ packages: [] }) }
    return { ok: false, json: async () => ({}) }
  }) as never
})

async function openSheet(onCreated?: (id: string) => void) {
  const startRef = { current: null as null | (() => void) }
  render(<NewCustomerPlan hideTrigger startRef={startRef} onCreated={onCreated} />)
  await waitFor(() => expect(startRef.current).not.toBeNull())
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  act(() => startRef.current!())
  await screen.findByLabelText('Customer name *')
}

describe('New customer sheet: Builder', () => {
  it('shows one "Save builder" button (no lead, quote or plan), address optional', async () => {
    await openSheet()
    fireEvent.click(screen.getByRole('radio', { name: 'Builder' }))
    expect(screen.getByRole('button', { name: 'Save builder' })).toBeInTheDocument()
    for (const n of ['Save as lead', 'Start a quote', 'Start a plan']) expect(screen.queryByRole('button', { name: n })).toBeNull()
    expect(screen.getByText('Street address (optional)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save builder' })).toBeDisabled() // needs a name
  })
  it('saves the customer only (POST /api/customers, never /api/leads) and opens its file; no address needed', async () => {
    await openSheet()
    fireEvent.click(screen.getByRole('radio', { name: 'Builder' }))
    fireEvent.change(screen.getByLabelText('Customer name *'), { target: { value: 'D.R. Horton' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save builder' }))
    await waitFor(() => expect(customerCalls).toHaveLength(1))
    release!()
    await waitFor(() => expect(push).toHaveBeenCalledWith('/c/cust-b'))
    expect(customerCalls[0]).toMatchObject({ name: 'D.R. Horton', category: 'new_build', address_text: null })
    const urls = (global.fetch as jest.Mock).mock.calls.map((c) => c[0] as string)
    expect(urls.some((u) => u.startsWith('/api/leads'))).toBe(false)
  })
  it('the tapped button says Saving... while it waits', async () => {
    await openSheet()
    fireEvent.click(screen.getByRole('radio', { name: 'Builder' }))
    fireEvent.change(screen.getByLabelText('Customer name *'), { target: { value: 'D.R. Horton' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save builder' }))
    expect(await screen.findByRole('button', { name: 'Saving...' })).toBeDisabled()
    await waitFor(() => expect(release).not.toBeNull())
    await act(async () => release!())
  })
  it('a double tap sends one request and makes one customer', async () => {
    await openSheet()
    fireEvent.click(screen.getByRole('radio', { name: 'Builder' }))
    fireEvent.change(screen.getByLabelText('Customer name *'), { target: { value: 'D.R. Horton' } })
    const b = screen.getByRole('button', { name: 'Save builder' })
    fireEvent.click(b)
    fireEvent.click(b)
    fireEvent.click(b)
    await waitFor(() => expect(customerCalls).toHaveLength(1))
    release!()
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    expect(customerCalls).toHaveLength(1)
  })
  it('M1: from a menu that passes onCreated (the Visits board) it still opens the file', async () => {
    const onCreated = jest.fn()
    await openSheet(onCreated)
    fireEvent.click(screen.getByRole('radio', { name: 'Builder' }))
    fireEvent.change(screen.getByLabelText('Customer name *'), { target: { value: 'D.R. Horton' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save builder' }))
    await waitFor(() => expect(customerCalls).toHaveLength(1))
    release!()
    await waitFor(() => expect(push).toHaveBeenCalledWith('/c/cust-b'))
    expect(onCreated).not.toHaveBeenCalled()
  })
  it('M2: someone who may not add customers sees a plain line instead of a button, and no lead button comes back', async () => {
    canAdd = false
    await openSheet()
    fireEvent.click(screen.getByRole('radio', { name: 'Builder' }))
    expect(screen.queryByRole('button', { name: 'Save builder' })).toBeNull()
    expect(screen.getByText('Only the office can add a builder. Ask an owner or admin.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save as lead' })).toBeNull()
  })
  it('without property tools the Builder category changes nothing (the usual three buttons)', async () => {
    projectTools = false
    await openSheet()
    fireEvent.click(screen.getByRole('radio', { name: 'Builder' }))
    expect(screen.queryByRole('button', { name: 'Save builder' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Save as lead' })).toBeInTheDocument()
  })
})

describe('New customer sheet: residential is unchanged', () => {
  it('keeps Save as lead / Start a quote / Start a plan, address required, and Save as lead still makes a lead', async () => {
    await openSheet()
    fireEvent.click(screen.getByRole('radio', { name: 'Residential' }))
    expect(screen.queryByRole('button', { name: 'Save builder' })).toBeNull()
    expect(screen.getByText('Street address *')).toBeInTheDocument()
    for (const n of ['Save as lead', 'Start a quote', 'Start a plan']) expect(screen.getByRole('button', { name: n })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Customer name *'), { target: { value: 'Pat Lee' } })
    // A name alone would save a lead that never shows in Leads: nothing is sent.
    fireEvent.click(screen.getByRole('button', { name: 'Save as lead' }))
    await new Promise((r) => setTimeout(r, 0))
    expect(push).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '704-555-0100' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save as lead' }))
    await waitFor(() => expect(push).toHaveBeenCalledWith('/leads/lead-1'))
    expect(customerCalls).toHaveLength(0)
  })
})
