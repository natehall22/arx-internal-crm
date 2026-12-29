/** @jest-environment node */
/**
 * The customer file around the tabbed job, by running the page function: which notes block and which paper links each
 * viewer gets. The element tree it returns is read; its children are not rendered.
 */
import FileSinglePage from '@/components/customer-file/FileSinglePage'
import { tabLabelsFor, tabsFor } from '@/lib/customer-file/access'
import { loadFile } from '@/lib/customer-file/load'

jest.mock('@/lib/customer-file/load', () => ({ loadFile: jest.fn() }))
jest.mock('@/lib/customer-file/header-money', () => ({ loadFileMoneyOnce: jest.fn(async () => ({ extras: null, zone: 'America/New_York', today: '2026-12-28', invoices: [], money: null, billing: false })) }))
jest.mock('@/lib/customer-file/abilities', () => ({ loadFileAbilities: jest.fn(async () => ({ canSendForm: false, canEditCustomer: false })), mayStartDeal: () => false }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: jest.fn(async () => ({ id: 'roofing', terms: { job: 'Job' }, features: {} })) }))
jest.mock('@/lib/customer-file/builder-state', () => ({ loadBuilderState: jest.fn(async () => null) }))
jest.mock('@/lib/quotes/last-sent', () => ({ lastLinkSends: jest.fn(async () => new Map()) }))
jest.mock('@/lib/customer-file/db', () => ({ fileDb: () => ({}) }))
jest.mock('@/components/customer-file/NeedsDoingStrip', () => ({ __esModule: true, default: jest.fn(async () => null) }))

type El = { type?: { name?: string }; props?: Record<string, unknown> }
/** Every element in the tree, slots passed as props included. */
function elements(node: unknown, out: El[] = [], seen = new Set<unknown>()): El[] {
  if (!node || typeof node !== 'object' || seen.has(node)) return out
  seen.add(node)
  if ('$$typeof' in node) out.push(node as El)
  for (const v of Object.values(node)) elements(v, out, seen)
  return out
}

const viewer = (over: Record<string, unknown> = {}) => ({ orgId: 'o1', ownerLike: false, managerLike: false, closerLike: false, setterLike: false, insideSales: false, pricingBarred: false, jobFinancials: false, jobBoard: true, ...over })
function file(tabs: string[], over: Record<string, unknown> = {}) {
  ;(loadFile as jest.Mock).mockResolvedValue({
    viewer: viewer(over),
    tabs,
    tabLabels: tabLabelsFor(),
    deal: { id: 'd1', status: 'won' },
    deals: [{ id: 'd1', status: 'won' }],
    customer: { id: 'c1', name: 'Pat Customer' },
    job: { id: 'j1', job_number: '26-0037', status: 'scheduled' },
    records: { quotes: [], jobs: [], agreements: [{ id: 'a1', opportunity_id: 'd1', status: 'pending_customer', pdf_url: null }] },
    stages: [],
    landing: null,
    proposalWord: 'Proposal',
    profile: { role: 'ops', ui_prefs: {} },
    canViewJobBilling: false,
    category: null,
  })
}
async function page(extra: Record<string, unknown> = {}) {
  const all = elements(await FileSinglePage({ customerId: 'c1', dealId: 'd1', openParam: undefined as never, ...extra }))
  const find = (name: string) => all.find((e) => e.type?.name === name)?.props
  return {
    agreementHref: (find('FileRecords')!.rows as { key: string; href: string }[]).find((r) => r.key === 'a:a1')!.href,
    allHref: find('Documents')?.allHref,
    notes: all.some((e) => e.props?.['data-job-tab'] === 'notes'),
    jobTab: find('TabBody')?.tab === 'job' && find('TabBody')?.jobView ? find('TabBody')!.jobTab : 'not tabbed',
  }
}

const FILES_NO_SALES = ['overview', 'job', 'files', 'notes']

it('a viewer with Files and no Sales gets the page, and an unsigned agreement lands on the job’s Files tab', async () => {
  file(FILES_NO_SALES)
  const first = await page()
  expect(first.agreementHref).toBe('/c/c1/d/d1?open=files#sec-files')
  expect(first.jobTab).not.toBe('not tabbed')
  expect(first.notes).toBe(false)
  file(FILES_NO_SALES)
  expect((await page({ openParam: 'files' })).jobTab).toBe('files')
})

it('a viewer with a job they may not see keeps the newest notes and the classic files link', async () => {
  const tabs = tabsFor(viewer({ jobBoard: false }) as never, { hasJob: true })
  expect(tabs).not.toContain('job')
  file(tabs, { jobBoard: false })
  const got = await page()
  expect(got.notes).toBe(true)
  expect(got.allHref).toContain('#sec-files')
  expect(got.jobTab).toBe('not tabbed')
})

it('asking for the sales side shows the classic file with its notes; agreements open in Sales', async () => {
  file(['overview', 'sales', 'job', 'files', 'notes'])
  const got = await page({ openParam: 'sales' })
  expect(got.notes).toBe(true)
  expect(got.agreementHref).toBe('/c/c1/d/d1?open=sales#contract-section')
  // The file has a job: "All files" on the classic page goes to its Files tab.
  expect(got.allHref).toBe('/c/c1/d/d1/job?tab=files')
})
