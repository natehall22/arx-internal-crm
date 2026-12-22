/** @jest-environment node */
// Today's "Needs you" strip (2026-12-22): counts in a fixed order, zero / not-loaded counts not drawn, and each count gated on the
// server like the page it opens (owners and office only; money and approvals for the owner; no company-wide counts for a
// category-limited person).
const runReport = jest.fn()
jest.mock('@/lib/reporting/run', () => ({ ...jest.requireActual('@/lib/reporting/run'), runReport: (...a: unknown[]) => runReport(...a), buildReportContext: jest.fn(async () => ({ orgId: 'o1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null })) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
const listBlockedQuotes = jest.fn(async (..._a: unknown[]): Promise<unknown[]> => [{ proposalId: 'p1' }])
jest.mock('@/lib/quotes/blocked', () => ({ listBlockedQuotes: (...a: unknown[]) => listBlockedQuotes(...a) }))
const bonusCount = { count: 3 as number | null, error: null as unknown }
jest.mock('@/lib/supabase/org-db', () => ({
  orgDb: () => ({ from: () => { const q: Record<string, unknown> = {}; for (const m of ['select', 'eq']) q[m] = () => q; q.then = (ok: (v: unknown) => unknown) => Promise.resolve(bonusCount).then(ok); return q } }),
}))

import { buildNeedsYouStrip } from '@/lib/needs-you-strip'
import { loadNeedsYouStrip, type NeedsYouStripCtx } from '@/lib/today-cards-server'

const owner = { id: 'u1', org_id: 'o1', role: 'admin' }
const base: NeedsYouStripCtx = {
  kind: 'owner', queues: [{ id: 'ai-changes', title: 'AI', count: 2, items: [{ id: 'a', title: 'x', detail: '', href: '/ai-changes/a', ref: '', note: '' }], empty: '' }],
  unpaidInvoices: { id: 'unpaid-invoices', title: 'Unpaid', count: 5, overdue: 2, items: [], empty: '' }, canOpenBilling: true, financials: true, marginTarget: 35, categoryLimited: false,
}

beforeEach(() => {
  runReport.mockReset()
  runReport.mockResolvedValue({ rows: [{ group: '26-1', ratio_margin: 20 }, { group: '26-2', ratio_margin: 40 }, { group: '26-3', ratio_margin: null }], summary: null, columns: [], matched: 3, scanned: 3, truncated: false })
  listBlockedQuotes.mockClear()
})

describe('buildNeedsYouStrip', () => {
  it('keeps a fixed order and drops zeros and counts that did not load', () => {
    const items = buildNeedsYouStrip({ aiDrafts: { count: 1 }, overdueInvoices: { count: 2, href: '/billing' }, payApprovals: { count: 0 }, quoteApprovals: null })
    expect(items.map((i) => [i.key, i.label, i.count])).toEqual([['overdue-invoices', 'Overdue invoices', 2], ['ai-drafts', 'AI draft to approve', 1]])
    expect(items[0]).toMatchObject({ href: '/billing', tone: 'bad' })
  })
})

describe('loadNeedsYouStrip gating', () => {
  it('owner with money: every list that exists, margin from the report’s own ratio per job (blank margin not counted)', async () => {
    const items = await loadNeedsYouStrip({} as never, owner, base)
    expect(items.map((i) => [i.key, i.count, i.href])).toEqual([
      ['overdue-invoices', 2, '/billing'], ['margin-under-target', 1, '/reports/explore?template=profit-by-job'], ['pay-approvals', 3, '/admin/bonuses'], ['quote-approvals', 1, '/proposals'], ['ai-drafts', 2, '/ai-changes/a'],
    ])
    expect(runReport.mock.calls[0][2]).toMatchObject({ dataset: 'jobs', groupBy: 'job_number', alsoRatio: ['margin'] })
  })
  it('an owner without reports:financials gets no margin count (and the report is never run)', async () => {
    const items = await loadNeedsYouStrip({} as never, owner, { ...base, financials: false })
    expect(items.map((i) => i.key)).not.toContain('margin-under-target')
    expect(runReport).not.toHaveBeenCalled()
  })
  it('no margin target = no margin count', async () => {
    expect((await loadNeedsYouStrip({} as never, owner, { ...base, marginTarget: null })).map((i) => i.key)).not.toContain('margin-under-target')
  })
  it('office: overdue and their own AI drafts only — no owner approvals, no margin', async () => {
    const items = await loadNeedsYouStrip({} as never, { ...owner, role: 'operations' }, { ...base, kind: 'ops' })
    expect(items.map((i) => i.key)).toEqual(['overdue-invoices', 'ai-drafts'])
    expect(listBlockedQuotes).not.toHaveBeenCalled()
  })
  it('no billing access = the overdue count opens nothing', async () => {
    const items = await loadNeedsYouStrip({} as never, owner, { ...base, canOpenBilling: false })
    expect(items.find((i) => i.key === 'overdue-invoices')?.href).toBeUndefined()
  })
  it('closers, setters and crew get no strip', async () => {
    for (const kind of ['closer', 'setter', 'crew'] as const) expect(await loadNeedsYouStrip({} as never, owner, { ...base, kind })).toEqual([])
  })
  it('a category-limited person gets no company-wide counts', async () => {
    const items = await loadNeedsYouStrip({} as never, owner, { ...base, categoryLimited: true })
    expect(items.map((i) => i.key)).toEqual(['ai-drafts'])
  })
})
