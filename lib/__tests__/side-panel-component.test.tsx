/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react'

// Like Next: the hook follows the address, on our own pushState and on Back.
jest.mock('next/navigation', () => {
  const React = jest.requireActual<typeof import('react')>('react')
  return {
    useSearchParams: () => {
      const search = React.useSyncExternalStore(
        (changed: () => void) => {
          const push = window.history.pushState.bind(window.history)
          window.history.pushState = (...args: Parameters<History['pushState']>) => { push(...args); changed() }
          window.addEventListener('popstate', changed)
          return () => window.removeEventListener('popstate', changed)
        },
        () => window.location.search
      )
      return React.useMemo(() => new URLSearchParams(search), [search])
    },
  }
})
const confirm = jest.fn()
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: (o: unknown) => confirm(o) }))

import JobPanel from '@/components/ops/JobPanel'
import { SidePanel, useSidePanelDirty, useSidePanelUrl } from '@/components/ui/side-panel'
import { createPanelGuard } from '@/lib/side-panel'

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

describe('job panel and Back', () => {
  const job = { id: 'j1', job_number: '26-0001', status: 'sold', address_text: '1 Elm St', sale_amount: 100, customer: { id: 'c', name: 'Ann', phone: '' } }
  const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({}) }))
  beforeEach(() => {
    fetchMock.mockClear()
    global.fetch = fetchMock as never
  })
  const money = (canViewCosts: boolean, canViewBilling: boolean) =>
    act(async () => {
      render(<JobPanel jobId="j1" job={job as never} tab="money" onTabChange={() => {}} onClose={() => {}} guard={createPanelGuard()} ownerName={null} canViewCosts={canViewCosts} canViewBilling={canViewBilling} />)
    })

  it('has no Money tab and fetches nothing when both money gates are off', async () => {
    await money(false, false)
    expect(screen.queryByRole('tab', { name: 'Money' })).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('has the Money tab and reads both routes when the gates are on', async () => {
    await money(true, true)
    expect(screen.getByRole('tab', { name: 'Money' })).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  function Board() {
    const panel = useSidePanelUrl()
    return (
      <>
        <button type="button" onClick={() => panel.open('j1')}>row</button>
        <SidePanel open={panel.id !== null} onClose={panel.close} guard={panel.guard} title="Job">body</SidePanel>
      </>
    )
  }

  it('Back closes the panel', async () => {
    render(<Board />)
    await act(async () => { fireEvent.click(screen.getByText('row')) })
    expect(window.location.search).toBe('?open=j1')
    expect(screen.getByTestId('side-panel')).toBeTruthy()
    await act(async () => {
      const popped = new Promise((done) => window.addEventListener('popstate', done, { once: true }))
      window.history.back()
      await popped
    })
    expect(screen.queryByTestId('side-panel')).toBeNull()
  })
})
