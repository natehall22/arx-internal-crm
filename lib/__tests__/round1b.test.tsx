/** Live-demo review round 1b: one agreement state, the folded setup line, money that never counts, owed beside unbilled. */
import { render, screen } from '@testing-library/react'

import { TileNumber } from '@/components/dashboard/CardGrid'
import FinishSetupCard from '@/components/today/FinishSetupCard'
import { agreementState, buildStages, quoteSent, sentQuoteLine, type StageStep } from '@/lib/customer-file/stage'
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
  expect(sentQuoteLine({ day: null, resent: false }, false)).toBe('Sent, waiting for a signature')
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
  // Either one on the top row brings the other up to it.
  expect(top(['unbilled-visits', 'a', 'b', 'c', 'unpaid-overdue'])).toEqual(['unpaid-overdue', 'unbilled-visits', 'a', 'b'])
  expect(top(['a', 'b', 'c', 'unbilled-visits', 'unpaid-overdue'])).toEqual(['a', 'b', 'unpaid-overdue', 'unbilled-visits'])
  expect(top(['a', 'b', 'c', 'd', 'unbilled-visits', 'unpaid-overdue'])).toEqual(['a', 'b', 'c', 'd'])
  // Only one of the two (no money access, no service plans): the owner's order is left alone.
  expect(top(['a', 'b', 'c', 'unpaid-overdue', 'd'])).toEqual(['a', 'b', 'c', 'unpaid-overdue'])
  expect(top(['unbilled-visits', 'a', 'b', 'c', 'd'])).toEqual(['unbilled-visits', 'a', 'b', 'c'])
})

it('a quote sent again says when it first went, on the company calendar', () => {
  const zone = 'America/New_York'
  expect(quoteSent('2026-12-21T02:00:00Z', null, zone)).toEqual({ day: '2026-12-20', resent: false })
  expect(quoteSent('2026-12-21T02:00:00Z', '2026-12-21T03:00:00Z', zone).resent).toBe(false)
  expect(sentQuoteLine(quoteSent('2026-12-20T15:00:00Z', '2026-12-23T15:00:00Z', zone), true)).toBe('First sent Dec 20, waiting for approval')
  expect(quoteSent(null, null, zone)).toEqual({ day: null, resent: false })
})

it('a plan sold on the spot is "Plan active", never "Quote approved"', () => {
  const steps = buildStages({ inspectionSet: false, hasProposal: false, signed: false, byApproval: true, quote: null, recurring: true, job: null })
  expect(steps.find((s) => s.key === 'signed')!.label).toBe('Plan active')
  expect(agreementState(steps, { signed: false, approvedQuoteOnly: false, proposalWord: 'Quote' })).toBe('Plan active')
})
