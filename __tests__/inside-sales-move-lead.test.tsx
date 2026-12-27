/** Saving from the call page: one request for a double tap, a question before a lead is moved, a tap guard over the next customer, and the result said out loud. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import InsideSalesPage from '@/app/inside-sales/page'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { toast } from '@/components/ui/toast'
import { HARNESS_INSIDE_SALES } from '@/e2e/fixtures'

jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(() => 'err'), dismiss: jest.fn() }) }))

jest.mock('next/navigation', () => ({ usePathname: () => '/inside-sales', useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }), useSearchParams: () => new URLSearchParams() }))

jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: jest.fn(async () => true) }))
jest.mock('@/components/appointments/CloseScheduleModal', () => ({
  __esModule: true,
  default: ({ open, onConfirm }: { open: boolean; onConfirm: (c: unknown) => void }) => (open ? <button onClick={() => onConfirm({})}>Use this slot</button> : null),
}))

let posts = 0
let ok = true
beforeEach(() => {
  posts = 0
  ok = true
  window.scrollTo = jest.fn()
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && String(url).includes('inside-sales-follow-up')) {
      posts += 1
      return { ok, status: ok ? 200 : 500, json: async () => (ok ? {} : { error: 'Server is down' }) }
    }
    return { ok: true, status: 200, json: async () => (String(url).includes('inside-sales') ? { ...HARNESS_INSIDE_SALES, canSelfAssign: true } : {}) }
  }) as never
})

const name = HARNESS_INSIDE_SALES.items.find((i) => i.callableNow)!.customerName

it('saves once on a double tap, guards the next card and says what happened', async () => {
  render(<InsideSalesPage />)
  const button = await screen.findByRole('button', { name: 'Unresponsive' })
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith(`${name} marked unresponsive`))
  expect(posts).toBe(1)
  expect(screen.getByTestId('tap-guard')).toBeTruthy()
  await waitFor(() => expect(screen.queryByTestId('tap-guard')).toBeNull(), { timeout: 2000 })
})

it('a failed save is an error toast naming the customer, with no guard left behind', async () => {
  ok = false
  render(<InsideSalesPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Unresponsive' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(`Not saved for ${name}. Server is down`))
  expect(screen.queryByTestId('tap-guard')).toBeNull()
})

it('asks before marking unresponsive, and Keep sends nothing', async () => {
  jest.mocked(confirmDialog).mockResolvedValueOnce(false)
  render(<InsideSalesPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Unresponsive' }))
  await waitFor(() => expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ title: `Mark ${name} unresponsive?`, confirmLabel: 'Mark unresponsive', cancelLabel: 'Keep' })))
  expect(posts).toBe(0)
})

/** Both clicks land before React redraws, so the lock, not the disabled button, has to stop the second. */
const doubleTap = (button: HTMLElement) => act(async () => { button.click(); button.click() })

it('Save on Log call logs one call for a double tap', async () => {
  render(<InsideSalesPage />)
  fireEvent.click((await screen.findAllByRole('button', { name: 'Log call' }))[0])
  fireEvent.click(screen.getByRole('button', { name: 'No Answer' }))
  await doubleTap(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Call logged'))
  expect(posts).toBe(1)
})

it('Schedule back books once for a double tap', async () => {
  render(<InsideSalesPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Schedule back' }))
  await doubleTap(await screen.findByRole('button', { name: 'Use this slot' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Use this slot' })).toBeNull())
  expect(posts).toBe(1)
})
