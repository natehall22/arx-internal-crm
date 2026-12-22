import { builderCardOf, builderContactsOf, parseBuilderContacts, redactDrill, shapeBuilderDrill, type DrillJob, type DrillProperty } from '@/lib/builders'
import type { LotFacts, LotJobFact } from '@/lib/lot-stage'
import type { BoardCrew } from '@/lib/development-board'

const labels = { trade: (s: string) => ({ sod: 'Sod', grade: 'Final grade' })[s] ?? s, day: (ymd: string) => `day ${ymd}` }

const prop = (id: string, community: string | null, lot: string | null, active = true): DrillProperty => ({ id, community, lot, address_text: `${id} Main St`, active })
const job = (id: string, property_id: string | null, o: Partial<DrillJob> = {}): DrillJob => ({ id, job_number: id.toUpperCase(), property_id, status: 'sold', scheduled_date: null, completed_at: null, ...o })
const fact = (j: DrillJob, o: Partial<LotJobFact> = {}): LotJobFact => ({ id: j.id, status: j.status, scheduled_date: j.scheduled_date, started_at: null, completed_at: j.completed_at, created_at: null, invoiced: false, paid: false, invoicedCents: null, ...o })
const crew = (id: string, jobId: string, propertyId: string, o: Partial<BoardCrew> = {}): BoardCrew => ({ id, job_id: jobId, property_id: propertyId, trade: 'sod', status: 'not_scheduled', scheduled_date: null, completed_at: null, ...o })

describe('shapeBuilderDrill', () => {
  const done = job('j1', 'p1', { status: 'complete', completed_at: '2026-12-01T10:00:00Z' })
  const booked = job('j2', 'p2')
  const loose = job('j9', null)
  const onOldLot = job('j8', 'p-old')
  const noDevJob = job('j3', 'p3')
  const props = [prop('p1', 'Summerfield', '12'), prop('p2', 'summerfield ', '16'), prop('p4', 'Crawford Oaks', '3'), prop('p3', null, null), prop('p-old', 'Summerfield', '99', false)]
  const facts = new Map<string, LotFacts>([
    ['p1', { jobs: [fact(done)], crews: [crew('w1', 'j1', 'p1', { status: 'completed', completed_at: '2026-12-01T10:00:00Z' })], mowing: false }],
    ['p2', { jobs: [fact(booked)], crews: [crew('w2', 'j2', 'p2', { status: 'scheduled', scheduled_date: '2026-12-22' }), crew('w3', 'j2', 'p2', { trade: 'grade', status: 'scheduled', scheduled_date: '2026-12-23' })], mowing: false }],
    ['p3', { jobs: [fact(noDevJob)], crews: [], mowing: false }],
    ['p4', { jobs: [], crews: [], mowing: false }],
  ])
  const drill = shapeBuilderDrill(props, [done, booked, loose, onOldLot, noDevJob], facts, labels)

  it('groups lots by development (one spelling, matched by key) and drops lots no longer serviced', () => {
    expect(drill.developments.map((d) => [d.name, d.lots.map((l) => l.name)])).toEqual([
      ['Crawford Oaks', ['Lot 3']],
      ['Summerfield', ['Lot 12', 'Lot 16']],
    ])
  })

  it('shows a lot without a development at the builder level', () => {
    expect(drill.lotsWithoutDevelopment.map((l) => [l.propertyId, l.jobs.map((j) => j.id)])).toEqual([['p3', ['j3']]])
  })

  it('shows jobs with no lot, or on a lot no longer serviced, at the builder level', () => {
    expect(drill.jobsWithoutLot.map((j) => j.id).sort()).toEqual(['j8', 'j9'])
  })

  it('% done is the board percent over development lots (1 of 3 lots finished), per development too', () => {
    expect(drill.percentDone).toBe(33)
    expect(drill.developments.find((d) => d.name === 'Summerfield')!.percentDone).toBe(50)
    expect(drill.developments.find((d) => d.name === 'Crawford Oaks')!.percentDone).toBe(0)
  })

  it('a job row says what is on it and the next booked day; stage is the lot rule over that job alone', () => {
    const lot16 = drill.developments.find((d) => d.name === 'Summerfield')!.lots[1]
    expect(lot16.jobs[0]).toMatchObject({ id: 'j2', name: 'Job J2', detail: 'Sod, Final grade · day 2026-12-22', stage: 'scheduled', stageLabel: 'Scheduled' })
    expect(lot16.detail).toBe('1 job · next: Sod, Final grade · day 2026-12-22')
    const lot12 = drill.developments.find((d) => d.name === 'Summerfield')!.lots[0]
    expect(lot12.jobs[0].stage).toBe('done')
    expect(lot12.stage).toBe('done')
  })

  it('a lot with no job says so and is Not started', () => {
    const lot3 = drill.developments[0].lots[0]
    expect(lot3).toMatchObject({ stage: 'not_started', detail: 'No job yet', jobs: [] })
  })

  it('no lots = null percent, nothing grouped', () => {
    const empty = shapeBuilderDrill([], [loose], new Map(), labels)
    expect(empty).toMatchObject({ developments: [], lotsWithoutDevelopment: [], percentDone: null })
    expect(empty.jobsWithoutLot.map((j) => [j.id, j.detail])).toEqual([['j9', 'Not scheduled']])
  })
})

describe('builderCardOf', () => {
  it('counts developments and lots, % done from stages, Active only with a live job', () => {
    const lots = [{ community: 'Oak', stage: 'paid' as const }, { community: 'oak ', stage: 'in_progress' as const }, { community: 'Elm', stage: 'done' as const }, { community: 'Elm', stage: 'not_started' as const }]
    expect(builderCardOf({ id: 'b', name: ' Pafford ', liveJobCount: 2 }, lots)).toEqual({ id: 'b', name: 'Pafford', status: 'active', developmentCount: 2, lotCount: 4, percentDone: 50 })
    expect(builderCardOf({ id: 'b', name: null, liveJobCount: 0 }, [])).toEqual({ id: 'b', name: 'Builder', status: 'prospect', developmentCount: 0, lotCount: 0, percentDone: null })
  })
})

describe('builder contacts (customers.contacts, migration 202612220050)', () => {
  it('before the migration / nothing saved: the customer row is the one contact', () => {
    expect(builderContactsOf({ name: 'Pafford', phone: '7045550100', email: null })).toEqual([{ name: 'Pafford', role: null, development: null, phone: '7045550100', email: null }])
    expect(builderContactsOf({ name: 'Pafford', phone: null, email: null, contacts: null })).toEqual([])
  })

  it('saved contacts win; junk shapes are ignored', () => {
    const saved = [{ name: 'Mark Ellis', role: 'Super', development: 'Summerfield', phone: '7045550101' }, { role: 'AP', email: 'ap@builder.test' }, 'nope', { name: '' }, [1]]
    expect(builderContactsOf({ name: 'Pafford', phone: '7045550100', email: null, contacts: saved })).toEqual([
      { name: 'Mark Ellis', role: 'Super', development: 'Summerfield', phone: '7045550101', email: null },
      { name: 'ap@builder.test', role: 'AP', development: null, phone: null, email: 'ap@builder.test' },
    ])
    expect(parseBuilderContacts({ name: 'x' })).toEqual([])
    expect(parseBuilderContacts([{ name: { a: 1 } }])).toEqual([])
  })
})

describe('redactDrill (closers: "show it exists, no details")', () => {
  it('blanks hidden jobs, the stage of their lot and the percent of their development; visible ones stay', () => {
    const props = [prop('p1', 'Oak', '1'), prop('p2', 'Oak', '2'), prop('p3', 'Elm', '3')]
    const jobs = [job('ja', 'p1', { status: 'complete', completed_at: '2026-12-01' }), job('jb', 'p2'), job('jc', 'p3'), job('jd', null)]
    const facts = new Map<string, LotFacts>(jobs.filter((j) => j.property_id).map((j) => [j.property_id as string, { jobs: [fact(j)], crews: [], mowing: false }]))
    const d = redactDrill(shapeBuilderDrill(props, jobs, facts, labels), new Set(['ja', 'jc']))
    const oak = d.developments.find((x) => x.name === 'Oak')!
    expect(oak.percentDone).toBeNull()
    expect(oak.lots[0]).toMatchObject({ stage: 'done', jobs: [{ id: 'ja' }] })
    expect(oak.lots[1]).toMatchObject({ stageHidden: true, detail: '1 job', jobs: [{ name: 'Job', hidden: true }] })
    expect(d.developments.find((x) => x.name === 'Elm')!.percentDone).toBe(0)
    expect(d.percentDone).toBeNull()
    expect(d.jobsWithoutLot[0]).toMatchObject({ hidden: true })
    expect(JSON.stringify(d)).not.toMatch(/"jb"|"jd"|JB|JD/)
  })
})
