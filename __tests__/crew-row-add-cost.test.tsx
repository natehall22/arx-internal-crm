/** @jest-environment jsdom */
// The Crews card's "Add cost" button: only with billing access, opens the shared AddCostSheet prefilled with the sub + trade.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import JobTradesCard from '@/components/ops/JobTradesCard'

jest.mock('@/hooks/useOrgFeatures', () => ({ useRoofingWord: () => (a: string) => a }))
jest.mock('@/components/ui/toast', () => ({ toast: { error: jest.fn() } }))

const TRADES = {
  canEdit: true,
  rollEnabled: false,
  orgTrades: [{ slug: 'gutters', label: 'Gutters', active: true }],
  trades: [
    { id: 't1', work_order_number: 'WO-1', trade: 'gutters', trade_source: 'manual', status: 'completed', scheduled_date: '2026-12-10', scheduled_time_start: null, install_days: 1, completed_at: null,
      sub: { id: 's1', company_name: 'WC Custom Gutters', phone: null, has_scheduling_email: true }, calendar_sync_error: null, has_calendar_event: false, missing_photo_tags: [], photo_count: 0, crew_link_url: null },
  ],
}

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => TRADES })) as unknown as typeof fetch
})

describe('crew row Add cost', () => {
  it('is hidden without billing access', async () => {
    render(<JobTradesCard jobId="j1" jobLabel="J" />)
    await screen.findByText('WC Custom Gutters')
    expect(screen.queryByRole('button', { name: 'Add cost' })).toBeNull()
  })

  it('opens the shared sheet prefilled with the sub name and trade, and reports a save', async () => {
    const onCostAdded = jest.fn()
    render(<JobTradesCard jobId="j1" jobLabel="J" canAddCost onCostAdded={onCostAdded} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add cost' }))
    expect((screen.getByLabelText('What was it for?') as HTMLInputElement).value).toBe('Gutters')
    expect((screen.getByLabelText(/Supplier or crew/) as HTMLInputElement).value).toBe('WC Custom Gutters')
    expect((screen.getByLabelText('Type') as HTMLSelectElement).value).toBe('subcontractor')
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string, init?: { method?: string }) =>
      init?.method === 'POST' ? { ok: true, json: async () => ({}) } : { ok: true, json: async () => TRADES })
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '2830' } })
    const buttons = screen.getAllByRole('button', { name: 'Add cost' })
    fireEvent.click(buttons[buttons.length - 1]) // the sheet's own submit comes after the row's button
    await waitFor(() => expect(onCostAdded).toHaveBeenCalled())
  })

  it('a viewer without cost amounts saves with no amount field and no amount sent', async () => {
    const onCostAdded = jest.fn()
    render(<JobTradesCard jobId="j1" jobLabel="J" canAddCost canSeeAmounts={false} onCostAdded={onCostAdded} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add cost' }))
    expect(screen.queryByLabelText('Amount')).toBeNull()
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string, init?: { method?: string }) =>
      init?.method === 'POST' ? { ok: true, json: async () => ({}) } : { ok: true, json: async () => TRADES })
    const buttons = screen.getAllByRole('button', { name: 'Add cost' })
    fireEvent.click(buttons[buttons.length - 1])
    await waitFor(() => expect(onCostAdded).toHaveBeenCalled())
    const post = (global.fetch as jest.Mock).mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body)).not.toHaveProperty('amount')
  })
})
