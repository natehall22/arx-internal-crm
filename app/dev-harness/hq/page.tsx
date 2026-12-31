/** HQ's screens with made-up companies, for the phone tests and pictures. Dev harness only (404 live). ?screen=home|empty|customer|new|past|people|sign-in|code */
import HarnessLook from '../HarnessLook'
import CustomerView from '@/components/hq/CustomerView'
import HomeView from '@/components/hq/HomeView'
import HqShell from '@/components/hq/HqShell'
import PeopleView from '@/components/hq/PeopleView'
import SignIn, { SignInFrame } from '@/components/hq/SignIn'
import TwoStep from '@/components/hq/TwoStep'
import { PageHeader } from '@/components/ui/page-header'
import type { CompanyFacts } from '@/lib/hq/facts'
import { flagsFor, nextCallOn, setupLabel, type SetupDays } from '@/lib/hq/rules'
import type { HqAccount, HqCustomer, HqNote, HqRequest } from '@/lib/hq/store'

const TODAY = '2027-02-10'
const facts = (n: number, name: string, over: Partial<CompanyFacts>): CompanyFacts => ({ orgId: `c${n}`, name, address: `company${n}.crm.example`, url: `https://company${n}.crm.example`, plan: 'Growth', addOns: [], partsOn: ['Online quote approval', 'Online payments', 'Service plans', 'Payroll', 'Time clock'], people: 12, peopleLately: 9, lastUsedAt: '2027-02-10T14:00:00Z', ...over })
const card = (n: number, name: string, over: Partial<HqAccount>): HqAccount => ({ id: `a${n}`, org_id: `c${n}`, name, start_date: '2027-01-04', price_cents: 39900, contact_name: 'Pat Example', contact_email: 'pat@company.example', contact_phone: '(555) 010-0100', moved_on: '2026-12-18', set_up_on: '2026-12-22', trained_on: '2026-12-29', first_bill_on: '2027-01-04', already_on: null, ended_on: null, back_on: null, created_at: '2026-12-15T15:00:00Z', ...over })
function customer(f: CompanyFacts | null, a: HqAccount | null, lastCallOn: string | null = null, openAsks = 0): HqCustomer {
  const state = { card: a ? { startDate: a.start_date, steps: a as SetupDays, madeOn: a.created_at.slice(0, 10), lastCallOn, alreadyOn: a.already_on, endedOn: a.ended_on, backOn: a.back_on } : null, usage: f ? { people: f.people, peopleLately: f.peopleLately, lastUsedOn: f.lastUsedAt?.slice(0, 10) ?? null } : null }
  return { key: f?.orgId ?? a!.id, name: f?.name ?? a!.name, facts: f, account: a, setup: setupLabel(state), lastCallOn, nextCallOn: a && !a.ended_on ? nextCallOn(a.start_date, lastCallOn, a.created_at.slice(0, 10)) : null, openAsks, flags: flagsFor(state, TODAY) }
}
const CUSTOMERS: HqCustomer[] = [
  customer(facts(1, 'Sample Outdoor Maintenance & Landscapes of the Gulf Coast', { addOns: ['Texting', 'The Gopher'] }), card(1, 'Sample Outdoor', { price_cents: 69800 }), null, 2),
  customer(facts(2, 'Example Exterior Cleaning', { plan: 'Essentials', people: 4, peopleLately: 0, lastUsedAt: '2027-01-28T14:00:00Z' }), card(2, 'Example Exterior', { price_cents: 19900 }), '2027-02-04'),
  customer(null, card(3, 'Placeholder Home Builders', { org_id: null, start_date: null, price_cents: null, moved_on: null, set_up_on: null, trained_on: null, first_bill_on: null, created_at: '2027-01-29T15:00:00Z' })),
  customer(facts(5, 'Sample Plumbing', { people: 7, peopleLately: 6 }), card(5, 'Sample Plumbing', { already_on: '2027-01-05' }), '2027-02-03'),
  customer(facts(7, 'Sample Fence Company', { people: 5, peopleLately: 3 }), card(7, 'Sample Fence Company', { start_date: '2027-03-01', trained_on: null, first_bill_on: null, set_up_on: '2027-02-08' })),
  customer(facts(6, 'Former Example Company', { people: 3, peopleLately: 0 }), card(6, 'Former Example Company', { ended_on: '2027-01-31' })),
  customer(facts(4, 'Test Roofing Company', { plan: 'Everything (no plan set)', people: 21, peopleLately: 18 }), null),
]
const note = (n: number, kind: HqNote['kind'], body: string, on: string): HqNote => ({ id: `n${n}`, account_id: 'a1', kind, body, happened_on: on, version: 1, created_at: `${on}T15:00:00Z`, created_by: n % 2 ? 'Nathan' : 'Evan', done_at: null, done_by: null })
const NOTES = [
  note(1, 'ask', 'Print the day sheet with the gate codes on it', '2027-02-02'),
  note(2, 'ask', 'A way to see last year’s invoices next to this year’s', '2027-01-20'),
  note(3, 'note', 'Crew leads like the phone app. The office still keeps a paper list on Mondays, because two of the crews start before the office opens and want to see the whole week on the wall.\n\nPat will try the shared screen in the shop for two weeks. If that works the paper list goes. Ask about it on the next call, and ask how the new gate codes are working for the early crew.', '2027-01-15'),
  note(4, 'change', 'Price: $698 a month. Start date: Jan 4, 2027', '2026-12-20'),
]
const REQUESTS: HqRequest[] = [
  { id: 'r1', source: 'website', name: 'Sam Example', company: 'Example Lawn & Irrigation', email: 'sam@lawn-and-irrigation.example', phone: '(555) 010-0111', details: 'Trade: Lawn and landscape\nTeam: 6-15 people\nUses now: Paper', created_at: '2027-02-09T15:00:00Z' },
  { id: 'r2', source: 'by_hand', name: 'Lee Sample', company: 'Sample Gutters', email: null, phone: '(555) 010-0122', details: null, created_at: '2027-02-08T15:00:00Z' },
]
const NONE = { on: false, until: null, visits: ['2027-01-08T15:00:00Z', '2026-12-22T15:00:00Z'], door: null }

export default function Harness(props: { searchParams?: { screen?: string } }) {
  return <><HarnessLook preset="pearl_sage" /><Screen {...props} /></>
}

function Screen({ searchParams }: { searchParams?: { screen?: string } }) {
  switch (searchParams?.screen) {
    case 'customer':
      return <CustomerView customer={CUSTOMERS[0]} notes={NOTES} support={NONE} ready today={TODAY} crms={[]} newPeople={2} />
    case 'new':
      return <CustomerView customer={CUSTOMERS[2]} notes={[]} support={null} ready today={TODAY} crms={[{ orgId: 'c9', name: 'Placeholder Home Builders' }]} newPeople={2} />
    case 'past':
      return <CustomerView customer={CUSTOMERS[5]} notes={[]} support={{ on: null, until: null, visits: null, door: null }} ready today={TODAY} crms={[]} newPeople={2} />
    case 'people':
      return <HqShell at="people" newPeople={2}><PageHeader title="New people" className="pb-0" /><PeopleView requests={REQUESTS} ready /></HqShell>
    case 'sign-in':
      return <SignIn problem="wrong" />
    case 'code':
      return <SignInFrame title="Enter your code"><TwoStep need="challenge" /></SignInFrame>
    case 'empty':
      return <HomeView customers={[{ ...CUSTOMERS[6], setup: 'Not set up yet' }]} ready={false} newPeople={0} day={TODAY} />
    default:
      return <HomeView customers={CUSTOMERS} ready newPeople={2} day={TODAY} />
  }
}
