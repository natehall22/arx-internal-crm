import { act, render, screen } from '@testing-library/react'

import WhenSeen from '@/components/customer-file/WhenSeen'
import { jobNextNeedsReads } from '@/lib/customer-file/job-next'
import { buildRecords } from '@/lib/customer-file/records'

describe('a job next step is deferred only when it needs reads', () => {
  const money = { label: 'Collect payment', tab: 'money' as const }
  it('status alone answers finished, cancelled and held jobs', () => {
    for (const s of ['collected', 'cancelled', 'on_hold']) expect(jobNextNeedsReads(s, money)).toBe(false)
    expect(jobNextNeedsReads('complete', { label: 'x', tab: 'job' })).toBe(false)
  })
  it('an open job, and a finished one that still asks for money, read', () => {
    for (const s of ['needs_scheduling', 'scheduled', 'in_progress']) expect(jobNextNeedsReads(s, null)).toBe(true)
    expect(jobNextNeedsReads('complete', money)).toBe(true)
  })
})

describe('WhenSeen', () => {
  let see: (hit: boolean) => void
  beforeEach(() => {
    ;(window as any).IntersectionObserver = class {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) { see = (hit) => cb([{ isIntersecting: hit }]) }
      observe() {}
      disconnect() {}
    }
  })
  afterEach(() => { delete (window as any).IntersectionObserver; window.location.hash = '' })

  it('mounts its body only once it comes near the screen', () => {
    render(<WhenSeen><p>body</p></WhenSeen>)
    expect(screen.queryByText('body')).toBeNull()
    act(() => see(false))
    expect(screen.queryByText('body')).toBeNull()
    act(() => see(true))
    expect(screen.getByText('body')).toBeTruthy()
  })
  it('mounts at once when the address asked for it, or names a spot', () => {
    render(<WhenSeen eager><p>asked</p></WhenSeen>)
    expect(screen.getByText('asked')).toBeTruthy()
    window.location.hash = '#materials'
    render(<WhenSeen><p>spot</p></WhenSeen>)
    expect(screen.getByText('spot')).toBeTruthy()
  })
})

describe('a waiting quote reads the same on the records list', () => {
  const rows = (awaiting?: () => boolean) =>
    buildRecords({ customerId: 'c1', quotes: [{ id: 'q1', opportunity_id: 'd1', status: 'viewed' }], agreements: [], jobs: [], invoices: [], words: { quote: 'Quote', job: 'Job' }, see: { quotes: true, quoteAmounts: true, agreements: false, jobs: false, money: false }, agreementHref: () => ({ href: '', action: '' }), awaiting })
  it('says "Awaiting approval" for an approval company, its own status otherwise', () => {
    expect(rows(() => true)[0].status.label).toBe('Awaiting approval')
    expect(rows()[0].status.label).toBeUndefined()
  })
})
