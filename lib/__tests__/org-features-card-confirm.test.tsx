/** Settings → Features: turning payroll, job costs or full reports off asks first, with what to settle (components/admin/OrgFeaturesCard.tsx). */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import OrgFeaturesCard from '@/components/admin/OrgFeaturesCard'
import { ConfirmHost } from '@/components/ui/confirm-dialog'
import { ORG_FEATURE_DEFS, ORG_FEATURE_KEYS, type OrgFeatures } from '@/lib/org-features'
import { planWarnings } from '@/lib/plan-presets'

const ALL = Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, true])) as OrgFeatures
const off = (k: keyof OrgFeatures) => screen.getByRole('button', { name: `Turn off ${ORG_FEATURE_DEFS[k].label}` })

it.each(['payroll', 'jobCosts', 'fullReports'] as const)('%s: nothing is saved until the person agrees', async (key) => {
  const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({}) }))
  global.fetch = fetchMock as never
  render(<><OrgFeaturesCard initial={ALL} /><ConfirmHost /></>)
  fireEvent.click(off(key))
  const dialog = await screen.findByRole('alertdialog')
  expect(planWarnings([key])).toHaveLength(1)
  expect(dialog).toHaveTextContent(planWarnings([key])[0])
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(fetchMock).not.toHaveBeenCalled()
  fireEvent.click(off(key))
  fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
  // One save. (Job costs also reads the switches again after it: trade bills follows it.)
  const saves = () => (fetchMock.mock.calls as unknown as Array<[string, { method?: string }?]>).filter(([, init]) => init?.method === 'PATCH')
  await waitFor(() => expect(saves()).toHaveLength(1))
  expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({ type: 'features', features: { [key]: false } })
})

it('any other part turns off in one tap', async () => {
  const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({}) }))
  global.fetch = fetchMock as never
  render(<><OrgFeaturesCard initial={ALL} /><ConfirmHost /></>)
  fireEvent.click(off('reminders'))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
})

it('the plan could not be read: says to try again, offers no switches and never "not in your plan"', () => {
  render(<OrgFeaturesCard initial={ALL} entitled={null} />)
  expect(screen.getByText(/Try again/)).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText(/Not in your plan/)).toBeNull()
})
