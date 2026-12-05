/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import TimeClockSettingsCard from '@/components/time/TimeClockSettingsCard'
import { DEFAULT_TIME_TRACKING_SETTINGS } from '@/lib/time-tracking'

// Labor burden box: an empty box never saves 0 (it keeps the saved %), a typed 0 does.
const sent: Array<Record<string, unknown>> = []
beforeEach(() => {
  sent.length = 0
  global.fetch = jest.fn(async (_url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PATCH') {
      const body = JSON.parse(init.body!) as { timeTracking: Record<string, unknown> }
      sent.push(body.timeTracking)
      return { ok: true, json: async () => ({ ok: true, settings: { ...DEFAULT_TIME_TRACKING_SETTINGS, laborBurdenPercent: body.timeTracking.laborBurdenPercent } }) }
    }
    return { ok: true, json: async () => ({ settings: { ...DEFAULT_TIME_TRACKING_SETTINGS, laborBurdenPercent: 18.5 }, roles: [] }) }
  }) as never
})

async function setup() {
  render(<TimeClockSettingsCard />)
  const box = (await screen.findByLabelText('Labor burden %')) as HTMLInputElement
  expect(box.value).toBe('18.5')
  return box
}

it('shows the saved % and says it changes past reports and never pay', async () => {
  await setup()
  expect(document.body.textContent).toContain('Changing it also changes past reports.')
  expect(document.body.textContent).toContain('Never changes anyone’s pay.')
})

it('an emptied box keeps the saved % on Save', async () => {
  const box = await setup()
  fireEvent.change(box, { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0].laborBurdenPercent).toBe(18.5)
  await waitFor(() => expect(box.value).toBe('18.5'))
})

it('a typed 0 saves 0; text that is not a number is refused before sending', async () => {
  const box = await setup()
  fireEvent.change(box, { target: { value: 'abc' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await screen.findByText('Labor burden % must be a number from 0 to 100')
  expect(sent).toHaveLength(0)
  fireEvent.change(box, { target: { value: '0' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0].laborBurdenPercent).toBe(0)
})
