/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import PurchaseOrdersCard from '@/components/ops/PurchaseOrdersCard'
import SupplierOrdersCard from '@/components/ops/SupplierOrdersCard'
import { NEW_PURCHASE_ORDER_EVENT } from '@/lib/purchase-orders'
import { fetchSupplierOrders } from '@/lib/supplier-orders-client'

jest.mock('@/lib/supplier-orders-client', () => ({ fetchSupplierOrders: jest.fn() }))
jest.mock('@/components/signing/PdfPages', () => () => null)

const view = { rollup: { summary: 'Nothing to order' }, cards: [], blockers: [], warnings: [], unassigned: [], nonPo: [], jobCancelled: false, canSend: true }

it('a job with nothing computed offers Add items, which asks for a new purchase order', async () => {
  ;(fetchSupplierOrders as jest.Mock).mockResolvedValue({ ok: true, json: view })
  const heard = jest.fn((e: Event) => e.preventDefault())
  window.addEventListener(NEW_PURCHASE_ORDER_EVENT, heard)
  render(<SupplierOrdersCard jobId="j1" />)
  fireEvent.click(await screen.findByRole('button', { name: '+ Add items' }))
  expect(heard).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Nothing to order')).not.toBeInTheDocument()
  window.removeEventListener(NEW_PURCHASE_ORDER_EVENT, heard)
})

it('someone who cannot send sees no add control', async () => {
  ;(fetchSupplierOrders as jest.Mock).mockResolvedValue({ ok: true, json: { ...view, canSend: false } })
  render(<SupplierOrdersCard jobId="j1" />)
  await screen.findByText('Nothing is listed automatically for this job.')
  expect(screen.queryByRole('button', { name: /Add/ })).not.toBeInTheDocument()
})

it('a tap before the purchase orders have loaded opens the editor once they arrive', async () => {
  let answer: (v: unknown) => void = () => undefined
  global.fetch = jest.fn().mockReturnValue(new Promise((r) => (answer = r))) as never
  render(<PurchaseOrdersCard jobId="j1" />)
  let opened = false
  act(() => {
    opened = !window.dispatchEvent(new CustomEvent(NEW_PURCHASE_ORDER_EVENT, { detail: { jobId: 'j1' }, cancelable: true }))
  })
  expect(opened).toBe(true)
  await act(async () => answer({ ok: true, json: async () => ({ orders: [], vendors: [], canEdit: true, canBill: false, showMoney: false, target: { reference: '26-1', address: null, scheduledDate: null, cancelled: false, jobId: 'j1', workOrderId: null } }) }))
  expect(await screen.findByRole('dialog', { name: 'New purchase order' })).toBeInTheDocument()
})
