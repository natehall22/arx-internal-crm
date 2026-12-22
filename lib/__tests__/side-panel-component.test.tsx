/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }))
const confirm = jest.fn()
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: (o: unknown) => confirm(o) }))

import { SidePanel, useSidePanelDirty } from '@/components/ui/side-panel'

function Form({ dirty }: { dirty: boolean }) {
  useSidePanelDirty(dirty)
  return <p>form</p>
}

const view = (dirty: boolean, onClose: () => void) =>
  render(
    <SidePanel open onClose={onClose} title="Job 1" fullPageHref="/ops/jobs/1">
      <Form dirty={dirty} />
    </SidePanel>
  )

const tapClose = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })) })

beforeEach(() => confirm.mockReset())

it('closes at once when nothing is unsaved', async () => {
  const onClose = jest.fn()
  view(false, onClose)
  await tapClose()
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(confirm).not.toHaveBeenCalled()
})

it('asks first when a form inside has unsaved changes', async () => {
  const onClose = jest.fn()
  confirm.mockResolvedValue(false)
  view(true, onClose)
  await tapClose()
  await act(async () => { fireEvent.keyDown(screen.getByTestId('side-panel'), { key: 'Escape' }) })
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(onClose).not.toHaveBeenCalled()
  confirm.mockResolvedValue(true)
  await tapClose()
  expect(onClose).toHaveBeenCalledTimes(1)
})
