import { DEFAULT_ORG_TRADES, type OrgTrade } from '@/lib/org-trades'
import { tradesOnJob } from '@/lib/job-trades'
import { loadJobTradeFacts } from '@/lib/job-trades-db'
import { projectState, projectTradeChips } from '@/lib/projects-list'

const trade = (slug: string, label: string, sort: number, active = true): OrgTrade => ({ slug, label, sort, active, matchKeywords: null })
/** A lawn company: its own trades, roofing and gutters switched off. */
const LAWN: OrgTrade[] = [trade('lawn_care', 'Lawn care', 10), trade('roofing', 'Roofing', 20, false), trade('landscaping', 'Landscaping', 30), trade('tractor_land_work', 'Tractor / land work', 40)]

const crews = (rows: Record<string, [string, string][]>) => new Map(Object.entries(rows).map(([id, list]) => [id, { crews: list.map(([t, status]) => ({ trade: t, status })), signed: [] as string[] }]))
const labels = (chips: { label: string }[]) => chips.map((c) => c.label)

describe('project trades', () => {
  it('shows every trade on a multi-trade job, in the company order, never "mixed"', () => {
    const chips = projectTradeChips({ project_type: 'mixed', production_jobs: [{ id: 'j', status: 'sold', job_type: 'mixed' }] }, crews({ j: [['siding', 'pending'], ['gutters', 'completed'], ['roofing', 'completed']] }), DEFAULT_ORG_TRADES)
    expect(labels(chips)).toEqual(['Roofing', 'Gutters', 'Siding'])
  })

  it('a removed crew does not count; the crews that remain are the trades', () => {
    const chips = projectTradeChips({ production_jobs: [{ id: 'j', status: 'collected', job_type: 'siding' }] }, crews({ j: [['siding', 'cancelled'], ['gutters', 'completed']] }), DEFAULT_ORG_TRADES)
    expect(labels(chips)).toEqual(['Gutters'])
  })

  it('with no crew row yet: the job type, or for "mixed" the sold scope text; a gutters-only job stored as a "mixed" project says Gutters', () => {
    expect(tradesOnJob({ jobType: 'gutters' }, DEFAULT_ORG_TRADES)).toEqual(['gutters'])
    expect(tradesOnJob({ jobType: 'mixed', scopeText: 'Gutters - White' }, DEFAULT_ORG_TRADES)).toEqual(['gutters'])
    expect(tradesOnJob({ jobType: 'mixed' }, DEFAULT_ORG_TRADES)).toEqual([])
    expect(labels(projectTradeChips({ project_type: 'mixed', scope_of_work: 'Gutters' }, new Map(), DEFAULT_ORG_TRADES))).toEqual(['Gutters'])
  })

  it("uses a custom company's labels, and the column default 'roofing' never shows where roofing is off", () => {
    expect(labels(projectTradeChips({ production_jobs: [{ id: 'j', status: 'sold', job_type: 'roofing' }] }, crews({ j: [['tractor_land_work', 'pending'], ['lawn_care', 'pending']] }), LAWN))).toEqual(['Lawn care', 'Tractor / land work'])
    expect(projectTradeChips({ project_type: 'roofing' }, new Map(), LAWN)).toEqual([])
    expect(projectTradeChips({ production_jobs: [{ id: 'j', status: 'sold', job_type: 'roofing' }] }, new Map(), LAWN)).toEqual([])
  })

  it('cancelled jobs add no trade while another job stands', () => {
    const chips = projectTradeChips({ production_jobs: [{ id: 'a', status: 'cancelled', job_type: 'siding' }, { id: 'b', status: 'sold', job_type: 'roofing' }] }, new Map(), DEFAULT_ORG_TRADES)
    expect(labels(chips)).toEqual(['Roofing'])
  })
})

describe('a finished job also shows its signed scope', () => {
  const crew = (trade: string, status: string) => ({ trade, status })

  it('adds Gutters beside the roofing crew row, or beside the job type when there is no row', () => {
    expect(tradesOnJob({ crews: [crew('roofing', 'completed')], signed: ['gutters'], jobType: 'roofing' }, DEFAULT_ORG_TRADES)).toEqual(['roofing', 'gutters'])
    expect(tradesOnJob({ signed: ['gutters'], jobType: 'roofing' }, DEFAULT_ORG_TRADES)).toEqual(['roofing', 'gutters'])
    expect(tradesOnJob({ crews: [crew('gutters', 'completed')], signed: ['gutters'], jobType: 'gutters' }, DEFAULT_ORG_TRADES)).toEqual(['gutters'])
  })

  it('skips a trade whose crew row was cancelled', () => {
    expect(tradesOnJob({ crews: [crew('roofing', 'completed'), crew('gutters', 'cancelled')], signed: ['gutters', 'siding'] }, DEFAULT_ORG_TRADES)).toEqual(['roofing', 'siding'])
  })
})

describe('loadJobTradeFacts', () => {
  type Row = Record<string, unknown>
  function db(tables: Record<string, Row[]>) {
    return {
      from(table: string) {
        const filters: ((r: Row) => boolean)[] = []
        const q: any = {
          select: () => q,
          not: () => q,
          order: () => q,
          range: () => q,
          eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), q),
          in: (col: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[col])), q),
          then: (ok: (v: unknown) => unknown) => ok({ data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }),
        }
        return q
      },
    } as any
  }
  const trades = DEFAULT_ORG_TRADES
  const job = (id: string, status: string, opp: string, proposal: string | null = null) => ({ id, org_id: 'o', status, linked_proposal_id: null, accepted_proposal_id: proposal, project: { opportunity_id: opp } })
  const contract = (opp: string, extra: Row) => ({ org_id: 'o', opportunity_id: opp, proposal_id: null, status: 'completed', agreement_type: 'installation', ...extra })

  it('reads ticked boxes and signed quote lines, for finished jobs, signed sale agreements and this company only', async () => {
    const facts = await loadJobTradeFacts(
      db({
        production_jobs: [job('box', 'collected', 'a'), job('line', 'complete', 'b', 'p1'), job('open', 'sold', 'a'), job('unsigned', 'collected', 'c')],
        order_form_contracts: [
          contract('a', { scope_gutters: true }),
          contract('b', { proposal_id: 'p1' }),
          contract('c', { scope_gutters: true, status: 'voided' }),
          contract('c', { scope_siding: true, agreement_type: 'contingency' }),
          contract('c', { scope_gutters: true, org_id: 'other' }),
        ],
        proposal_line_items: [{ proposal_id: 'p1', name: 'Seamless Gutters', category: 'addons' }],
        work_orders: [],
      }),
      'o',
      ['box', 'line', 'open', 'unsigned'],
      trades
    )
    expect(['box', 'line', 'open', 'unsigned'].map((id) => facts.get(id)?.signed)).toEqual([['gutters'], ['gutters'], [], []])
  })
})

describe('project status filter', () => {
  const state = (status: string, ...jobs: string[]) => projectState({ status, production_jobs: jobs.map((s, i) => ({ id: String(i), status: s })) })

  it('sorts every job status into active, done or cancelled', () => {
    for (const s of ['sold', 'materials', 'scheduled', 'in_progress', 'on_hold']) expect(state('open', s).bucket).toBe('active')
    for (const s of ['complete', 'collected']) expect(state('open', s).bucket).toBe('done')
    expect(state('open', 'cancelled').bucket).toBe('cancelled')
  })

  it('an open job wins over a finished one, a finished one over a cancelled one', () => {
    expect(state('open', 'collected', 'sold')).toEqual({ bucket: 'active', status: 'sold', jobId: '1' })
    expect(state('open', 'cancelled', 'collected')).toEqual({ bucket: 'done', status: 'collected', jobId: '1' })
  })

  it('with no job, the project status decides', () => {
    expect(state('open').bucket).toBe('active')
    expect(state('collected').bucket).toBe('done')
    expect(state('cancelled').bucket).toBe('cancelled')
  })
})
