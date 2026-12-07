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

  it('saves through the existing self-generated route with the reason (one writer)', async () => {
    render(<PayrollAttributionEditor opportunityId="O1" initial={initial} canEdit />)
    const box = document.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(box.checked).toBe(true)
    fireEvent.click(box) // untick
    fireEvent.change(document.querySelector('input[type="text"]') as HTMLInputElement, { target: { value: 'Setter did the lead' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save self-generated' })) })
    const put = calls.find((c) => c.url === '/api/admin/payroll/self-generated')!
    expect(put.init?.method).toBe('PATCH')
    expect(JSON.parse(String(put.init?.body))).toEqual({ opportunity_id: 'O1', is_self_generated: false, reason: 'Setter did the lead' })
  })

  it('the writer refusing (reason needed after signing) is shown, not swallowed', async () => {
    selfGenResponse = { ok: false, error: 'Give a reason for changing sale credit after the contract was signed.' }
    render(<PayrollAttributionEditor opportunityId="O1" initial={initial} canEdit />)
    fireEvent.click(document.querySelector('input[type="checkbox"]') as HTMLInputElement)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save self-generated' })) })
    expect(toastError).toHaveBeenCalledWith('Give a reason for changing sale credit after the contract was signed.')
    expect(JSON.parse(String(calls.find((c) => c.url.includes('self-generated'))!.init?.body)).reason).toBeNull()
  })

  it('save is off until the box changes', () => {
    render(<PayrollAttributionEditor opportunityId="O1" initial={initial} canEdit />)
    expect((screen.getByRole('button', { name: 'Save self-generated' }) as HTMLButtonElement).disabled).toBe(true)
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
