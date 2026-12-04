/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ServicePlanTemplatesCard from '@/components/service-plans/ServicePlanTemplatesCard'

const load = (canEdit: boolean) => ({
  ready: true,
  canEdit,
  templates: [],
  starters: [],
  trades: [{ slug: 'lawn_care', label: 'Lawn care' }],
  crews: [],
  people: [],
})

function mockFetch(canEdit: boolean) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (url === '/api/admin/job-setup/trades') {
      return { ok: true, json: async () => ({ trades: [{ slug: 'lawn_care', label: 'Lawn care', active: true }, { slug: 'pool_care', label: 'Pool care', active: true }] }) }
    }
    return { ok: true, json: async () => load(canEdit) }
  }) as unknown as typeof fetch
  return calls
}

describe('New plan template: + Add a service type', () => {
  it('owner sees the option, adds through the trades route and gets it selected', async () => {
    const calls = mockFetch(true)
    render(<ServicePlanTemplatesCard />)
    fireEvent.click(await screen.findByRole('button', { name: /new plan template|new template|add/i }))
    const select = (await screen.findByLabelText(/Service type/)) as HTMLSelectElement
    expect(Array.from(select.options).map((o) => o.text)).toContain('+ Add a service type…')
    fireEvent.change(select, { target: { value: '__add_service_type__' } })
    fireEvent.change(await screen.findByLabelText('New service type name'), { target: { value: 'Pool care' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add service type' }))
    await waitFor(() => expect((screen.getByLabelText(/Service type/) as HTMLSelectElement).value).toBe('pool_care'))
    const post = calls.find((c) => c.url === '/api/admin/job-setup/trades')!
    expect(post.init?.method).toBe('POST')
    expect(JSON.parse(String(post.init?.body))).toEqual({ action: 'add', label: 'Pool care' })
  })

  it('shows the server error plainly', async () => {
    mockFetch(true)
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) =>
      url === '/api/admin/job-setup/trades' ? { ok: false, json: async () => ({ error: 'Pool care is already on the list' }) } : { ok: true, json: async () => load(true) },
    )
    render(<ServicePlanTemplatesCard />)
    fireEvent.click(await screen.findByRole('button', { name: /new plan template|new template|add/i }))
    fireEvent.change(await screen.findByLabelText(/Service type/), { target: { value: '__add_service_type__' } })
    fireEvent.change(await screen.findByLabelText('New service type name'), { target: { value: 'Pool care' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add service type' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Pool care is already on the list')
  })

  it('non-owner does not see the option', async () => {
    mockFetch(false)
    render(<ServicePlanTemplatesCard />)
    await screen.findByText(/plan template/i)
    expect(screen.queryByRole('button', { name: /new plan template/i })).toBeNull()
    expect(screen.queryByText('+ Add a service type…')).toBeNull()
  })

  it('409 for a turned-off trade offers "Turn it back on" and selects it', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      if (url === '/api/admin/job-setup/trades') {
        if (!init?.method) return { ok: true, status: 200, json: async () => ({ trades: [{ slug: 'lawn_care', label: 'Lawn care', active: true }, { slug: 'pool_care', label: 'Pool care', active: false }] }) }
        const b = JSON.parse(String(init.body))
        if (b.action === 'add') return { ok: false, status: 409, json: async () => ({ error: 'Pool care is already on the list' }) }
        return { ok: true, status: 200, json: async () => ({ trades: [] }) }
      }
      return { ok: true, status: 200, json: async () => load(true) }
    }) as unknown as typeof fetch
    render(<ServicePlanTemplatesCard />)
    fireEvent.click(await screen.findByRole('button', { name: /new plan template|new template|add/i }))
    fireEvent.change(await screen.findByLabelText(/Service type/), { target: { value: '__add_service_type__' } })
    fireEvent.change(await screen.findByLabelText('New service type name'), { target: { value: 'Pool  care' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add service type' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Turn it back on' }))
    await waitFor(() => expect((screen.getByLabelText(/Service type/) as HTMLSelectElement).value).toBe('pool_care'))
    expect(calls.some((c) => c.init?.body && JSON.parse(String(c.init.body)).action === 'setActive')).toBe(true)
  })
})
