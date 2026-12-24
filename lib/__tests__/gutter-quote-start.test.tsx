/** The quote builder's gutter start: one line at the measured feet, an existing one updated, never a $0 or invented line. */
import { renderHook, waitFor } from '@testing-library/react'

import { useGutterStart } from '@/components/proposals/useGutterStart'

const toastError = jest.fn()
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { error: (m: string) => toastError(m) }) }))

const ITEM = { id: 'gut', name: 'Seamless Gutters' }
const answer = (body: unknown) => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => body })) as never
}
const good = { measurement: { feet: 159 }, item: ITEM }

function start(over: Partial<Parameters<typeof useGutterStart<typeof ITEM>>[0]> = {}) {
  const spies = { setItemQuantity: jest.fn(), setLineQuantity: jest.fn(), onStart: jest.fn() }
  const props = { mode: 'only', opportunityId: 'd1', loading: false, status: null, items: new Map([[ITEM.id, ITEM]]), lines: [], ...spies, ...over } as Parameters<typeof useGutterStart<typeof ITEM>>[0]
  const hook = renderHook(() => useGutterStart(props))
  return { ...spies, hook }
}

beforeEach(() => {
  toastError.mockClear()
  answer(good)
})

it('puts the measured feet on the company item, once', async () => {
  const s = start()
  await waitFor(() => expect(s.setItemQuantity).toHaveBeenCalledWith(ITEM, 159))
  s.hook.rerender()
  expect(s.setItemQuantity).toHaveBeenCalledTimes(1)
  expect(s.onStart).toHaveBeenCalledWith('only')
})
it('updates a line of the same name instead of adding a second', async () => {
  const s = start({ lines: [{ id: 'l1', pricebook_item_id: null, name: 'seamless gutters', unit: 'lf' }] })
  await waitFor(() => expect(s.setLineQuantity).toHaveBeenCalledWith('l1', 159))
  expect(s.setItemQuantity).not.toHaveBeenCalled()
})
it('two gutter lines: says so and changes neither', async () => {
  const s = start({ lines: [{ id: 'l1', pricebook_item_id: 'gut', name: 'Seamless Gutters', unit: 'lf' }, { id: 'l2', pricebook_item_id: 'gut', name: 'Seamless Gutters', unit: 'lf' }] })
  await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/2 gutter lines.*159 ft/)))
  expect(s.setLineQuantity).not.toHaveBeenCalled()
  expect(s.setItemQuantity).not.toHaveBeenCalled()
})
it.each([
  [{ measurement: { feet: 159 }, item: null }, /No gutter price book item/],
  [{ measurement: null, item: ITEM }, /No gutter measurement/],
  [{ measurement: { feet: 159 }, item: { id: 'elsewhere', name: 'Other' } }, /not on this quote’s price list/],
])('says so and adds nothing: %#', async (body, message) => {
  answer(body)
  const s = start()
  await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringMatching(message)))
  expect(s.setItemQuantity).not.toHaveBeenCalled()
  expect(s.setLineQuantity).not.toHaveBeenCalled()
})
it('never changes a sent quote', async () => {
  const s = start({ status: 'sent' })
  await waitFor(() => expect(global.fetch).toHaveBeenCalled())
  await new Promise((r) => setTimeout(r, 20))
  expect(s.setItemQuantity).not.toHaveBeenCalled()
  expect(s.onStart).not.toHaveBeenCalled()
})
it('does nothing on an ordinary quote', () => {
  const s = start({ mode: null })
  expect(global.fetch).not.toHaveBeenCalled()
  expect(s.onStart).not.toHaveBeenCalled()
})
