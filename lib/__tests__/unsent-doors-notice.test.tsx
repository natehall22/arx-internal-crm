/** @jest-environment jsdom */
/** Doors with no name go out only after a second step that names the login and the company. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import UnsentDoorsNotice from '@/app/(canvass-app)/canvass/components/UnsentDoorsNotice'
import { ConfirmHost } from '@/components/ui/confirm-dialog'

const onClaim = jest.fn()
beforeEach(() => {
  onClaim.mockClear()
  render(
    <>
      <UnsentDoorsNotice others={0} unclaimed={[{ created_at: '2026-12-24T20:10:00Z' }]} login={{ name: 'Jordan Vale', email: 'jordan@example.test', company: 'Example Lawn' }} signedInAsOther={false} onClaim={onClaim} />
      <ConfirmHost />
    </>
  )
  fireEvent.click(screen.getByText('Yes, send as Jordan'))
})

it('the first tap sends nothing: it names the person, login and company', async () => {
  await screen.findByText('Send 1 unsent door as Jordan Vale?')
  expect(screen.getByText('Company: Example Lawn')).toBeTruthy()
  expect(screen.getByText(/Signed in as jordan@example\.test/)).toBeTruthy()
  expect(onClaim).not.toHaveBeenCalled()
})
it('Go back keeps them', async () => {
  fireEvent.click(await screen.findByText('Go back'))
  await waitFor(() => expect(screen.queryByText('Company: Example Lawn')).toBeNull())
  expect(onClaim).not.toHaveBeenCalled()
})
it('the second yes sends them', async () => {
  fireEvent.click(await screen.findByText('Yes, I knocked them'))
  await waitFor(() => expect(onClaim).toHaveBeenCalledTimes(1))
})
