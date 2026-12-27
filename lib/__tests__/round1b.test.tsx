/** Live-demo review round 1b: one agreement state, the folded setup line, money that never counts, owed beside unbilled. */
import { render, screen } from '@testing-library/react'

import { TileNumber } from '@/components/dashboard/CardGrid'
import FinishSetupCard from '@/components/today/FinishSetupCard'
import { agreementState, sentQuoteLine, type StageStep } from '@/lib/customer-file/stage'
import { splitTickers, type CardData, type TileData } from '@/lib/dashboard-cards'
import { buildFinishSetupItems, setupUnderWay } from '@/lib/finish-setup'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

it('the header and the Sales summary say what the stepper says', () => {
  const step = (label: string, byApproval = true) => [{ key: 'signed', label, tab: 'sales', state: 'current', byApproval } as StageStep]
  const base = { signed: false, approvedQuoteOnly: false, proposalWord: 'Quote' }
  expect(agreementState(step('Awaiting approval'), base)).toBe('Awaiting approval')
  expect(agreementState(step('Approved'), base)).toBe('Quote approved')
  expect(agreementState(step('Approval'), base)).toBe('Not signed')
  // ARX signs: its steps are never by approval.
  expect(agreementState(step('Signed', false), base)).toBe('Not signed')
  expect(agreementState(step('Signed', false), { ...base, signed: true })).toBe('Signed')
  expect(sentQuoteLine(null, false)).toBe('Sent, waiting for a signature')
})

const facts = { hasLogo: true, pricebookItems: 1, crews: 1, planTemplates: 1, hasPhone: true, hasEmail: true, servicePlansOn: false, customers: 3, goals: 0, users: 4, quotes: 2 }

it('a company with customers and quotes gets one line that opens to what is left', () => {
  const items = buildFinishSetupItems(facts)
  expect(setupUnderWay(items)).toBe(true)
  expect(setupUnderWay(buildFinishSetupItems({ ...facts, quotes: 0 }))).toBe(false)
  expect(setupUnderWay(buildFinishSetupItems({ ...facts, customers: 0 }))).toBe(false)
  render(<FinishSetupCard items={items} folded />)
  expect(screen.getByText('1 setup step left')).toBeInTheDocument()
  expect(screen.queryByText('Get set up')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: /Set a monthly goal/, hidden: true })).toHaveAttribute('href', '/admin/goals')
})

const tile = (key: string, over: Partial<TileData> = {}) => ({ kind: 'tile', key, label: key, value: 9135, display: 'money', goal: null, ...over }) as CardData

it('money is drawn at its real amount from the first frame', () => {
  const { container } = render(<TileNumber t={tile('unbilled-visits') as TileData} />)
  expect(container.textContent).toBe('$9,135')
  expect(container.querySelector('.count-pre')).toBeNull()
})

it('"Done, not billed yet" sits beside "Unpaid and overdue" on the top row', () => {
  const top = (keys: string[]) => splitTickers(keys.map((k) => tile(k))).tickers.map((t) => t.key)
  expect(top(['a', 'b', 'unpaid-overdue', 'c', 'd', 'unbilled-visits'])).toEqual(['a', 'b', 'unpaid-overdue', 'unbilled-visits'])
  expect(top(['a', 'b', 'c', 'unpaid-overdue', 'unbilled-visits'])).toEqual(['a', 'b', 'unpaid-overdue', 'unbilled-visits'])
  expect(top(['unpaid-overdue', 'a', 'b', 'c', 'unbilled-visits'])).toEqual(['unpaid-overdue', 'unbilled-visits', 'a', 'b'])
  // Only one of the two (no money access, no service plans): the owner's order is left alone.
  expect(top(['a', 'b', 'c', 'unpaid-overdue', 'd'])).toEqual(['a', 'b', 'c', 'unpaid-overdue'])
  expect(top(['unbilled-visits', 'a', 'b', 'c', 'd'])).toEqual(['unbilled-visits', 'a', 'b', 'c'])
})
