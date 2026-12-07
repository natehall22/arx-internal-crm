import { act, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'

import FixTargetArrival from '@/components/FixTargetArrival'
import PayrollAttributionEditor from '@/components/payroll/PayrollAttributionEditor'

const toastError = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/components/ui/toast', () => ({ toast: { error: (m: string) => toastError(m) } }))

const initial = { opportunity_id: 'O1', setter_user_id: 'u2', closer_user_id: 'u1', setter_name: 'Sam', closer_name: 'Cal', is_self_generated: true }
let calls: Array<{ url: string; init?: RequestInit }> = []
let selfGenResponse: { ok: boolean; error?: string } = { ok: true }

beforeEach(() => {
  jest.useFakeTimers()
  calls = []
  toastError.mockClear()
  selfGenResponse = { ok: true }
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (url === '/api/users') return { ok: true, json: async () => ({ users: [{ id: 'u1', full_name: 'Cal' }] }) }
    return { ok: selfGenResponse.ok, json: async () => ({ error: selfGenResponse.error }) }
  }) as never
  Element.prototype.scrollIntoView = jest.fn()
  Element.prototype.getClientRects = function () { return [{}] as never }
})
afterEach(() => jest.useRealTimers())

describe('Self-generated toggle on the sale-credit card', () => {
  it('shows for a super admin (canEdit) and is read-only text for everyone else', () => {
    const { unmount } = render(<PayrollAttributionEditor opportunityId="O1" initial={initial} canEdit />)
    expect(document.querySelector('input[type="checkbox"][data-fix-field="self-generated"]')).not.toBeNull()
    unmount()
    render(<PayrollAttributionEditor opportunityId="O1" initial={initial} canEdit={false} />)
    expect(document.querySelector('input[type="checkbox"]')).toBeNull()
    expect(screen.getByText('Self-generated').closest('div')!.textContent).toContain('Yes')
  })

  it('ONE Save sends setter, closer, the flag and the reason together, through the sale-credit writer route', async () => {
    render(<PayrollAttributionEditor opportunityId="O1" initial={initial} canEdit />)
    const box = document.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(box.checked).toBe(true)
    fireEvent.click(box) // untick
    fireEvent.change(document.querySelector('input[type="text"]') as HTMLInputElement, { target: { value: 'Setter did the lead' } })
    expect(screen.queryByRole('button', { name: /Save self-generated/ })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    const puts = calls.filter((c) => c.url.startsWith('/api/') && c.url !== '/api/users')
    expect(puts).toHaveLength(1)
    expect(puts[0].url).toBe('/api/admin/payroll/self-generated')
    expect(puts[0].init?.method).toBe('PATCH')
    expect(JSON.parse(String(puts[0].init?.body))).toEqual({ opportunity_id: 'O1', setter_user_id: 'u2', owner_user_id: 'u1', is_self_generated: false, reason: 'Setter did the lead' })
  })

  it('a setter-only save does not touch the flag', async () => {
    render(<PayrollAttributionEditor opportunityId="O1" initial={{ ...initial, is_self_generated: null }} canEdit />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(JSON.parse(String(calls.find((c) => c.url.includes('self-generated'))!.init?.body))).not.toHaveProperty('is_self_generated')
  })

  it('the writer refusing is shown, and the reason and the unsaved box are kept', async () => {
    selfGenResponse = { ok: false, error: 'Give a reason for changing sale credit after the contract was signed.' }
    render(<PayrollAttributionEditor opportunityId="O1" initial={initial} canEdit />)
    const box = document.querySelector('input[type="checkbox"]') as HTMLInputElement
    fireEvent.click(box)
    fireEvent.change(document.querySelector('input[type="text"]') as HTMLInputElement, { target: { value: 'because' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(toastError).toHaveBeenCalledWith('Give a reason for changing sale credit after the contract was signed.')
    expect((document.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('because')
    expect(box.checked).toBe(false)
  })

  it('after a successful save the reason is cleared and the box shows the saved value', async () => {
    const onSaved = jest.fn()
    render(<PayrollAttributionEditor opportunityId="O1" initial={initial} canEdit onSaved={onSaved} />)
    fireEvent.click(document.querySelector('input[type="checkbox"]') as HTMLInputElement)
    fireEvent.change(document.querySelector('input[type="text"]') as HTMLInputElement, { target: { value: 'because' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect((document.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('')
    expect((document.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(false)
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ is_self_generated: false }))
  })

  it('the conflict link focuses the toggle', async () => {
    render(
      <div>
        <div id="payroll-attribution-section"><PayrollAttributionEditor opportunityId="O1" initial={initial} canEdit /></div>
        <FixTargetArrival target={{ anchor: 'payroll-attribution-section', field: 'self-generated' }} />
      </div>
    )
    await act(async () => { jest.advanceTimersByTime(10) })
    expect(document.activeElement).toBe(document.querySelector('input[data-fix-field="self-generated"]'))
  })
})
