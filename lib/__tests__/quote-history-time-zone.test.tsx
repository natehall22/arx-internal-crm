/** Quote times show in the company's zone, on both sides of the March and November clock changes. */
import { render, screen } from '@testing-library/react'

let zone = 'America/Chicago'
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgTimeZone: () => zone }))
jest.mock('@/components/proposal-pdf-render', () => ({ renderProposalPdfBlob: jest.fn() }))
jest.mock('@/components/ui/toast', () => ({ toast: { error: jest.fn() } }))

import ProposalSnapshotHistory from '@/components/proposals/ProposalSnapshotHistory'

it.each([
  ['America/Chicago', '2026-03-08T07:30:00Z', 'Mar 8, 2026, 1:30 AM'],
  ['America/Chicago', '2026-03-08T08:30:00Z', 'Mar 8, 2026, 3:30 AM'],
  ['America/Chicago', '2026-11-01T06:30:00Z', 'Nov 1, 2026, 1:30 AM'],
  ['America/Chicago', '2026-11-01T08:30:00Z', 'Nov 1, 2026, 2:30 AM'],
  ['America/Los_Angeles', '2026-12-24T04:00:00Z', 'Dec 23, 2026, 8:00 PM'],
  ['America/New_York', '2026-12-24T04:00:00Z', 'Dec 23, 2026, 11:00 PM'],
])('%s %s reads %s', async (z, createdAt, shown) => {
  zone = z
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ snapshots: [{ id: 's1', createdAt, reason: 'pdf', total: 100 }] }) })) as never
  render(<ProposalSnapshotHistory proposalId="p1" />)
  expect(await screen.findByText(shown)).toBeInTheDocument()
})
