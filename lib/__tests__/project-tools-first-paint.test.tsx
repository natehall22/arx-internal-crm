/** The job page's project tools follow the switches the SERVER sent: there at once, and there when the browser's own permissions read fails. */
import { render, screen } from '@testing-library/react'

import JobProjectTools from '@/components/project-tools/JobProjectTools'
import { harnessBills } from '@/e2e/bills-fixtures'
import { HARNESS_BUDGET } from '@/e2e/fixtures'

let urls: string[]
beforeEach(() => {
  urls = []
  global.fetch = jest.fn(async (url: string) => {
    urls.push(url)
    if (url.includes('/api/me/effective-permissions')) return { ok: false, status: 503, json: async () => ({ error: 'plan_unread' }) }
    const body = url.endsWith('/budget') ? { ...HARNESS_BUDGET, history: [] } : url.endsWith('/bills') ? harnessBills() : { ready: true, canEdit: true, selections: [], repName: '' }
    return { ok: true, status: 200, json: async () => body }
  }) as never
})
const jobReads = () => urls.filter((u) => u.startsWith('/api/ops/')).map((u) => u.split('/').at(-1)).sort()

it.each([
  ['budget and selections, as on every page before trade bills', { projectTools: true, tradeBills: false }, ['budget', 'selections']],
  ['with trade bills', { projectTools: true, tradeBills: true }, ['bills', 'budget', 'selections']],
  ['trade bills alone', { projectTools: false, tradeBills: true }, ['bills']],
])('%s: asked for on the first paint, and shown with the permissions read answering 503', async (_n, features, reads) => {
  render(<JobProjectTools part="money" features={features} jobId="j1" canEdit isOwner />)
  expect(jobReads()).toEqual(reads)
  if (features.projectTools) expect(await screen.findByTestId('budget-card')).toBeInTheDocument()
  if (features.tradeBills) expect(await screen.findByTestId('bills-card')).toBeInTheDocument()
})
