/** Labor hours on screen: an older, slower reply never lands under newer filters, and a failed read leaves no old rows. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import LaborReportClient from '@/app/reports/labor/LaborReportClient'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }), usePathname: () => '/reports/labor' }))

const report = (address: string) => ({
  unitLabel: 'pallet', capped: false, ready: true, withMoney: false, byWorkType: [],
  options: { crews: [], leads: [], developments: [], builders: [{ id: 'b1', name: 'Oak Homes' }], workTypes: [], units: [] },
  average: { jobs: 1, units: 1, crewHours: 1, hoursPerUnit: 1, minPerUnit: null, maxPerUnit: null, avgCrewSize: 1, leftOut: { noTime: 0, noUnits: 0, soldOnly: 0 }, byCrew: [] },
  rows: [{ jobId: address, jobNumber: '1', address, people: '', crewSize: 1, flags: [] }],
})

it('keeps the newest reply, and clears the rows when a read fails', async () => {
  const replies: ((r: { ok: boolean; body: unknown }) => void)[] = []
  global.fetch = jest.fn(() => new Promise((done) => replies.push((r) => done({ ok: r.ok, json: async () => r.body })))) as never
  render(<LaborReportClient defaultFrom="2026-10-01" defaultTo="2026-12-28" />)
  replies[0]({ ok: true, body: report('1 First St') })
  await screen.findAllByText('1 First St')
  // Pick a builder (read 2, slow), then take its chip off again (read 3, fast).
  fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
  fireEvent.change(screen.getByLabelText('Builder'), { target: { value: 'b1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Show' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Remove filter Oak Homes' }))
  replies[2]({ ok: true, body: report('3 Third St') })
  await screen.findAllByText('3 Third St')
  replies[1]({ ok: true, body: report('2 Second St') })
  await new Promise((r) => setTimeout(r, 0))
  expect(screen.queryByText('2 Second St')).toBeNull()
  // A failed read: its words, and none of the old rows.
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Show' }))
  replies[3]({ ok: false, body: { error: 'Try again later.' } })
  await screen.findByText('Try again later.')
  await waitFor(() => expect(screen.queryByText('3 Third St')).toBeNull())
})
