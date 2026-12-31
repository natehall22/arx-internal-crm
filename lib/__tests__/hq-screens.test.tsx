/** What the HQ screens say and do in the browser. */
import { fireEvent, render, screen, within } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn(), replace: jest.fn() }), usePathname: () => '/hq' }))

import { CorrectNote } from '@/components/hq/CustomerForms'
import HomeView from '@/components/hq/HomeView'
import type { HqCustomer } from '@/lib/hq/store'

// The test browser has no randomUUID.
beforeAll(() => { Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: () => '00000000-0000-4000-8000-000000000001' }) })

const customer = (name: string, setup: string, over: Partial<HqCustomer> = {}): HqCustomer => ({
  key: name, name, setup, lastCallOn: null, nextCallOn: '2027-03-04', openAsks: 0, flags: [],
  facts: { orgId: name, name, address: null, url: null, plan: 'Growth', addOns: [], partsOn: [], people: 3, peopleLately: 2, lastUsedAt: null },
  account: { id: name, org_id: name, name, start_date: '2027-01-04', price_cents: null, contact_name: null, contact_email: null, contact_phone: null, moved_on: null, set_up_on: null, trained_on: null, first_bill_on: null, already_on: null, ended_on: null, back_on: null, created_at: '2027-01-01T12:00:00Z' },
  ...over,
})

it('"All good" only once setup is done; before that it says "Setting up"', () => {
  render(<HomeView ready newPeople={0} day="2027-02-10" customers={[customer('Done Co', 'Done'), customer('Halfway Co', 'Next: train their people'), customer('Late Co', 'Next: train their people', { flags: [{ kind: 'setup', text: 'x' }] }), customer('New Co', 'Not filled in yet', { account: null })]} />)
  const customers = within(screen.getByRole('region', { name: /^Customers/ }))
  const card = (name: string) => customers.getByText(name).closest('li')!.textContent!
  const says = (name: string) => ['All good', 'Setting up', 'Stuck'].filter((w) => card(name).includes(w))
  expect([says('Done Co'), says('Halfway Co'), says('Late Co'), says('New Co')]).toEqual([['All good'], ['Setting up'], ['Stuck'], []])
})

it('the box for correcting a note is as tall as the note, and grows while typing', () => {
  const height = jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return (this as HTMLTextAreaElement).value?.length ?? 0 })
  render(<CorrectNote customerKey="c" today="2027-02-10" note={{ id: 'n', body: 'w'.repeat(300), happened_on: '2027-02-09', version: 1 }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Correct this' }))
  const box = screen.getByLabelText('What was said') as HTMLTextAreaElement
  expect(box.style.height).toBe('302px')
  fireEvent.change(box, { target: { value: 'w'.repeat(500) } })
  expect(box.style.height).toBe('502px')
  height.mockRestore()
})
