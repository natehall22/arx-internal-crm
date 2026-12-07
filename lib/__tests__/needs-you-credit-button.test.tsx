import { render, screen } from '@testing-library/react'
import React from 'react'

import NeedsYouList from '@/components/ops/NeedsYouList'
import { jobProblemHref, type DataHealthReport } from '@/lib/data-health'

jest.mock('@/components/ops/CloseOutAppointments', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/ops/FixPayPlanButton', () => ({ __esModule: true, default: () => null }))

const report = {
  generatedAt: '2026-12-07T12:00:00Z',
  count: 1,
  appointments: [],
  jobs: [
    {
      kind: 'job', jobId: 'J1', jobNumber: '26-0001', status: 'complete', addressText: '1 Main St',
      problems: [
        { code: 'self_gen_setter_conflict', area: 'credit', message: 'Marked self-generated but also has a different setter.', fixLabel: 'Fix sale credit', fixHref: jobProblemHref('J1', 'self_gen_setter_conflict'), blocksPay: true },
        { code: 'crew_past_due', area: 'ops', message: 'Roofing crew was due.', fixLabel: 'Open crews', fixHref: jobProblemHref('J1', 'crew_past_due'), blocksPay: false },
      ],
    },
  ],
} as unknown as DataHealthReport

describe('Needs you: sale-credit fix button', () => {
  it('a super admin gets the button, pointing at the setter picker', () => {
    render(<NeedsYouList report={report} canFixCredit />)
    expect(screen.getByRole('link', { name: 'Fix sale credit' }).getAttribute('href')).toBe('/ops/jobs/J1?at=payroll-attribution-section&field=setter')
  })
  it('anyone else sees no button (the card is read-only for them), other rows keep theirs', () => {
    render(<NeedsYouList report={report} />)
    expect(screen.queryByRole('link', { name: 'Fix sale credit' })).toBeNull()
    expect(screen.getByTestId('credit-owner-only').textContent).toBe('Only an owner can change sale credit')
    expect(screen.getByRole('link', { name: 'Open crews' }).getAttribute('href')).toBe('/ops/jobs/J1?at=job-trades')
  })
})
