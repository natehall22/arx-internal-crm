/**
 * Arriving from a fix link: the block is found (even while its section is still collapsed), scrolled into view, ringed
 * and the first control to fix gets focus; when the block never shows, the section is scrolled to instead.
 */
import { act, render } from '@testing-library/react'
import React from 'react'

import FixTargetArrival from '@/components/FixTargetArrival'
import PayrollAttributionEditor from '@/components/payroll/PayrollAttributionEditor'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/components/ui/toast', () => ({ toast: { error: jest.fn() } }))

const attribution = { opportunity_id: 'O1', setter_user_id: 'u2', closer_user_id: 'u1', setter_name: 'Sam', closer_name: 'Cal' }

beforeEach(() => {
  jest.useFakeTimers()
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ users: [{ id: 'u1', full_name: 'Cal' }, { id: 'u2', full_name: 'Sam' }] }) })) as never
  Element.prototype.scrollIntoView = jest.fn()
  Element.prototype.animate = jest.fn() as never
  // jsdom has no layout: an element is "laid out" unless it sits inside a collapsed (tailwind `hidden`) block.
  Element.prototype.getClientRects = function (this: Element) { return (this.closest('.hidden') ? [] : [{}]) as never }
})
afterEach(() => jest.useRealTimers())

function Page({ open, field }: { open: boolean; field?: string }) {
  // The money part of the job page: hidden (tailwind `hidden`) until opened, like the one-scroll job page.
  return (
    <div>
      <div className={open ? '' : 'hidden'}>
        <div id="payroll-attribution-section">
          <PayrollAttributionEditor opportunityId="O1" initial={attribution} canEdit />
        </div>
      </div>
      <FixTargetArrival target={{ anchor: 'payroll-attribution-section', field }} fallbackId="sec-job" />
      <section id="sec-job" />
    </div>
  )
}

describe('FixTargetArrival', () => {
  it('scrolls to the block, rings it and focuses the setter picker (self-generated + different setter)', async () => {
    render(<Page open field="setter" />)
    await act(async () => { jest.advanceTimersByTime(10) })
    const block = document.getElementById('payroll-attribution-section') as HTMLElement
    const setter = document.querySelector('[data-fix-field="setter"]') as HTMLElement
    // The CONTROL is centred (a block taller than a phone would hide it), not the block.
    expect(setter.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
    expect((Element.prototype.scrollIntoView as jest.Mock).mock.instances).toEqual([setter]) // only the control scrolled, never the block
    expect(block.getAttribute('data-fix-arrived')).toBe('true')
    expect(block.animate).toHaveBeenCalled()
    expect(document.activeElement).toBe(setter)
  })

  it('with no control to focus, the block itself scrolls to the top', async () => {
    render(<Page open field="nothing-here" />)
    await act(async () => { jest.advanceTimersByTime(10) })
    // an unknown field falls back to the first fix control in the block (the setter picker); a block with none scrolls itself
    const bare = document.createElement('div'); bare.id = 'bare'; document.body.appendChild(bare)
    const { unmount } = render(<FixTargetArrival target={{ anchor: 'bare' }} />)
    await act(async () => { jest.advanceTimersByTime(10) })
    expect(bare.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
    unmount(); bare.remove()
  })

  it('finds a control that lives outside the block but names it (phone quick-action buttons)', async () => {
    render(
      <div>
        <div id="job-status-section"><button className="hidden" data-fix-field="collected" data-fix-for="job-status-section">Desktop</button></div>
        <div data-fix-ring id="phone"><button data-fix-field="collected" data-fix-for="job-status-section">Phone</button></div>
        <FixTargetArrival target={{ anchor: 'job-status-section', field: 'collected' }} />
      </div>
    )
    await act(async () => { jest.advanceTimersByTime(10) })
    expect(document.activeElement?.textContent).toBe('Phone')
    expect(document.getElementById('phone')!.getAttribute('data-fix-arrived')).toBe('true')
  })

  it('removes ?at and ?field from the address once it has arrived (Refresh / Back do not replay it)', async () => {
    window.history.replaceState(null, '', '/c/1/d/2/job?at=payroll-attribution-section&field=setter&open=job')
    render(<Page open field="setter" />)
    await act(async () => { jest.advanceTimersByTime(10) })
    expect(window.location.search).toBe('?open=job')
  })

  it('focuses the closer picker when the closer is what is missing', async () => {
    render(<Page open field="closer" />)
    await act(async () => { jest.advanceTimersByTime(10) })
    expect((document.activeElement as HTMLElement).getAttribute('data-fix-field')).toBe('closer')
  })

  it('waits while the section is collapsed, then arrives once it opens', async () => {
    const { rerender } = render(<Page open={false} field="setter" />)
    await act(async () => { jest.advanceTimersByTime(500) })
    expect(document.getElementById('payroll-attribution-section')!.getAttribute('data-fix-arrived')).toBeNull()
    rerender(<Page open field="setter" />)
    await act(async () => { jest.advanceTimersByTime(200) })
    expect(document.getElementById('payroll-attribution-section')!.getAttribute('data-fix-arrived')).toBe('true')
  })

  it('never shown: scrolls to the section instead of staying at the top', async () => {
    render(<Page open={false} />)
    await act(async () => { jest.advanceTimersByTime(4500) })
    expect((document.getElementById('sec-job') as HTMLElement).scrollIntoView).toHaveBeenCalled()
  })
})
