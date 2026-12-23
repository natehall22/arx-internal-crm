/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import JobQuickLinks from '@/components/job/JobQuickLinks'
import MaterialsOrderCard from '@/components/ops/MaterialsOrderCard'

const scope = { total_squares: 20, roof_measurement_linear: null, line_items: [] } as never

beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ overrides: [] }) }) as never
})

it('the editable list follows roofWork, not the job type', async () => {
  // A siding job with a Roofing crew: roofWork true, the list shows.
  const on = render(<MaterialsOrderCard scope={scope} jobId="j1" roofWork />)
  expect(await screen.findByText('Materials Order List')).toBeInTheDocument()
  on.unmount()
  // A roofing job whose roof crew was removed: roofWork false, no roof list.
  const off = render(<MaterialsOrderCard scope={scope} jobId="j1" roofWork={false} />)
  expect(off.container).toBeEmptyDOMElement()
})

it('the supplier order sheet link follows the same value', () => {
  const job = { id: 'j1', sold_scope: {}, job_type: 'roofing' }
  const off = render(<JobQuickLinks job={{ ...job, roof_work: false } as never} />)
  expect(screen.queryByText(/Supplier order sheet/)).not.toBeInTheDocument()
  off.unmount()
  render(<JobQuickLinks job={{ ...job, job_type: 'siding', roof_work: true } as never} />)
  expect(screen.getByText(/Supplier order sheet/)).toBeInTheDocument()
})
