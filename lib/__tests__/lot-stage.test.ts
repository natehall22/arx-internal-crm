/** @jest-environment node */
import { buildLanding, landingChips, isLandingChipId, stuckReason, type LandingContext, type LandingLot } from '@/lib/development-landing'
import { developmentProgress, lotLineOf, lotStage, lotStepIndex, lotWorkStage, LOT_STAGE_LABELS, progressText, type LotFacts, type LotJobFact } from '@/lib/lot-stage'
import type { BoardCrew } from '@/lib/development-board'

const job = (id: string, o: Partial<LotJobFact> = {}): LotJobFact => ({ id, status: 'sold', scheduled_date: null, started_at: null, completed_at: null, created_at: '2026-12-01T12:00:00Z', invoiced: false, paid: false, invoicedCents: null, ...o })
const crew = (id: string, trade: string, o: Partial<BoardCrew> = {}): BoardCrew => ({ id, job_id: 'j1', property_id: 'p1', trade, status: 'pending', scheduled_date: null, completed_at: null, ...o })
const facts = (o: Partial<LotFacts> = {}): LotFacts => ({ jobs: [], crews: [], mowing: false, ...o })
const done = (id: string, trade: string) => crew(id, trade, { status: 'completed', completed_at: '2026-12-03T12:00:00Z' })

describe('lotStage: every stage', () => {
  it('no job and no crew is Not started', () => expect(lotStage(facts())).toBe('not_started'))
  it('a job with no crews and nothing booked (the "no job" loader bug) is Not started, and a booked one is Scheduled', () => {
    expect(lotStage(facts({ jobs: [job('j1')] }))).toBe('not_started')
    expect(lotWorkStage(facts({ jobs: [job('j1', { scheduled_date: '2026-12-10' })] }))).toBe('scheduled')
  })
  it('a booked crew is Scheduled', () => expect(lotStage(facts({ jobs: [job('j1')], crews: [crew('a', 'grade', { scheduled_date: '2026-12-10' })] }))).toBe('scheduled'))
  it('one crew done and another open is In progress; a started job is In progress', () => {
    expect(lotStage(facts({ jobs: [job('j1')], crews: [done('a', 'grade'), crew('b', 'sod')] }))).toBe('in_progress')
    expect(lotStage(facts({ jobs: [job('j1', { status: 'in_progress' })] }))).toBe('in_progress')
  })
  it('Done needs EVERY crew done, whatever the work types are called', () => {
    expect(lotStage(facts({ jobs: [job('j1')], crews: [done('a', 'grade'), done('b', 'interior_cleaning'), crew('c', 'beds')] }))).toBe('in_progress')
    expect(lotStage(facts({ jobs: [job('j1')], crews: [done('a', 'grade'), done('b', 'interior_cleaning'), done('c', 'beds')] }))).toBe('done')
  })
  it('a job with no crews is done when the job is complete', () => expect(lotStage(facts({ jobs: [job('j1', { status: 'complete' })] }))).toBe('done'))
  it('several jobs on the lot: one open job keeps it from Done', () => {
    const f = facts({ jobs: [job('j1', { status: 'complete' }), job('j2')] })
    expect(lotStage(f)).toBe('in_progress')
    expect(lotStage({ ...f, jobs: [job('j1', { status: 'complete' }), job('j2', { status: 'collected' })] })).toBe('done')
  })
  it('Invoiced needs every job invoiced; Paid needs every job paid', () => {
    const j = (o: Partial<LotJobFact>) => job('j1', { status: 'complete', ...o })
    expect(lotStage(facts({ jobs: [j({ invoiced: true })] }))).toBe('invoiced')
    expect(lotStage(facts({ jobs: [j({ invoiced: true }), job('j2', { status: 'complete' })] }))).toBe('done')
    expect(lotStage(facts({ jobs: [j({ invoiced: true, paid: true })] }))).toBe('paid')
  })
  it('a cancelled crew is ignored', () => expect(lotStage(facts({ jobs: [job('j1')], crews: [done('a', 'grade'), crew('b', 'sod', { status: 'cancelled' })] }))).toBe('done'))
  it('Mowing until sold replaces Done only, never open work', () => {
    expect(lotStage(facts({ mowing: true, jobs: [job('j1')], crews: [done('a', 'grade')] }))).toBe('mowing')
    expect(lotStage(facts({ mowing: true, jobs: [job('j1')], crews: [done('a', 'grade'), crew('b', 'sod')] }))).toBe('in_progress')
    expect(lotStage(facts({ mowing: true }))).toBe('not_started')
    expect(lotWorkStage(facts({ mowing: true, jobs: [job('j1')], crews: [done('a', 'grade')] }))).toBe('done')
    expect(LOT_STAGE_LABELS.mowing).toBe('Mowing until sold')
    expect(lotStepIndex('mowing')).toBe(lotStepIndex('done'))
  })
})

describe('crews decide when a job has crews (M1) and invoiced/paid mix (L1)', () => {
  it('a job marked complete with a crew still to do is NOT done, and that crew stays on the ready list', () => {
    const f = facts({ jobs: [job('j1', { status: 'complete' })], crews: [done('a', 'grade'), crew('b', 'interior_clean')] })
    expect(lotStage(f)).toBe('in_progress')
    expect(buildLanding([L('p1', f)], ctx).ready[0].detail).toBe('interior_clean not scheduled')
  })
  it('a job marked complete with all crews done is done; with no crews the job status decides', () => {
    expect(lotStage(facts({ jobs: [job('j1', { status: 'complete' })], crews: [done('a', 'grade')] }))).toBe('done')
    expect(lotStage(facts({ jobs: [job('j1', { status: 'complete' })] }))).toBe('done')
    expect(lotStage(facts({ jobs: [job('j1')], crews: [done('a', 'grade')] }))).toBe('done')
  })
  it('one job invoiced and another paid is Invoiced', () => {
    expect(lotStage(facts({ jobs: [job('j1', { status: 'complete', invoiced: true }), job('j2', { status: 'collected', invoiced: true, paid: true })] }))).toBe('invoiced')
  })
  it('lotLineOf says the lot-wide answer next to one job\'s own stage', () => {
    const f = facts({ jobs: [job('j1'), job('j2')], crews: [done('a', 'grade'), crew('b', 'sod'), crew('c', 'beds', { job_id: 'j2' }), crew('d', 'x', { job_id: 'j2', status: 'completed', completed_at: '2026-12-03T12:00:00Z' })] })
    expect(lotLineOf(f)).toBe('Lot: In progress · 2 of 4 crews done')
    expect(lotStage({ jobs: [f.jobs[0]], crews: f.crews.filter((c) => c.job_id === 'j1'), mowing: false })).toBe('in_progress')
    expect(lotLineOf(facts())).toBe('Lot: Not started')
  })
})

describe('crews at work (L3) and the mowing route (L4)', () => {
  const atWork = crew('a', 'sod', { status: 'in_progress', scheduled_date: '2026-12-15', install_days: 2, assigned_sub_id: 's1' })
  const f = facts({ jobs: [job('j1', { created_at: '2026-11-01T00:00:00Z' })], crews: [atWork] })
  it('an in-progress crew whose days cover today is not behind and is on Today by crew', () => {
    expect(stuckReason(f, ctx)).toBeNull()
    expect(buildLanding([L('p1', f)], ctx).today[0].items).toHaveLength(1)
  })
  it('once its days are over it is behind', () => expect(stuckReason(f, { ...ctx, today: '2026-12-18' })).toBe('Behind: Sod was due Dec 15'))
  it("today's recurring mowing visits are listed under their crew", () => {
    const m = buildLanding([L('p1', facts({ mowing: true, mowingToday: [{ id: 'v1', assigned_sub_id: 's1' }, { id: 'v2', assigned_sub_id: null }] }))], ctx)
    expect(m.today.map((c) => [c.crewName, c.items[0].detail])).toEqual([['Green Crew', 'Mowing'], ['No crew assigned yet', 'Mowing']])
  })
})

describe('developmentProgress', () => {
  it('counts per stage and the finished percent', () => {
    const p = developmentProgress(['paid', 'done', 'mowing', 'in_progress', 'not_started', 'not_started', 'scheduled', 'invoiced'].map((stage) => ({ stage: stage as never })))
    expect(p.total).toBe(8)
    expect(p.counts.not_started).toBe(2)
    expect(p.finished).toBe(4)
    expect(p.percent).toBe(50)
    expect(progressText(p)).toBe('2 not started · 1 scheduled · 1 in progress · 1 done · 1 mowing until sold · 1 invoiced · 1 paid')
  })
  it('13 lots of one builder: the total is the lot count, an empty development is 0%', () => {
    expect(developmentProgress(Array.from({ length: 13 }, () => ({ stage: 'not_started' as const }))).total).toBe(13)
    expect(developmentProgress([]).percent).toBe(0)
  })
})

const ctx: LandingContext = { today: '2026-12-16', stuckDays: 7, tradeLabel: (s) => ({ grade: 'Final grade', sod: 'Sod' } as Record<string, string>)[s] ?? s, crewName: (id) => (id === 's1' ? 'Green Crew' : null), toDay: (at) => at.slice(0, 10) }
const L = (id: string, f: LotFacts): LandingLot => ({ propertyId: id, customerId: 'c1', customerName: 'D.R. Horton', community: 'Oak Ridge', lot: id.replace('p', ''), address: `${id} Oak Dr`, facts: f })

describe('stuck detection', () => {
  it('behind = open work booked for a past day', () => {
    expect(stuckReason(facts({ jobs: [job('j1')], crews: [crew('a', 'sod', { scheduled_date: '2026-12-09' })] }), ctx)).toBe('Behind: Sod was due Dec 9')
  })
  it('stuck = nothing moved for the setting (working days), default 7', () => {
    const f = facts({ jobs: [job('j1', { created_at: '2026-12-01T12:00:00Z' })], crews: [crew('a', 'sod', { created_at: '2026-12-01T12:00:00Z' })] })
    expect(stuckReason(f, ctx)).toBe('Nothing for 11 working days')
    expect(stuckReason(f, { ...ctx, today: '2026-12-08' })).toBeNull() // 5 working days
    expect(stuckReason(f, { ...ctx, today: '2026-12-09' })).toBeNull() // 6
    expect(stuckReason(f, { ...ctx, today: '2026-12-10' })).toBe('Nothing for 7 working days') // 7+ is stuck
    expect(stuckReason(f, { ...ctx, today: '2026-12-10', stuckDays: 8 })).toBeNull() // the org setting moves it
  })
  it('a finished crew counts as movement', () => {
    const f = facts({ jobs: [job('j1', { created_at: '2026-11-01T00:00:00Z' })], crews: [done('a', 'grade'), crew('b', 'sod')] }) // done Dec 3
    expect(stuckReason(f, { ...ctx, today: '2026-12-08' })).toBeNull()
    expect(stuckReason(f, { ...ctx, today: '2026-12-16' })).toBe('Nothing for 9 working days')
  })
  it('future booking', () => expect(stuckReason(facts({ jobs: [job('j1', { created_at: '2026-11-01T00:00:00Z' })], crews: [crew('a', 'sod', { scheduled_date: '2026-12-20' })] }), ctx)).toBeNull())
  it('finished lots', () => {
    expect(stuckReason(facts({ jobs: [job('j1', { status: 'complete', created_at: '2026-11-01T00:00:00Z' })] }), ctx)).toBeNull()
    expect(stuckReason(facts({ mowing: true, jobs: [job('j1', { status: 'complete', created_at: '2026-11-01T00:00:00Z' })] }), ctx)).toBeNull()
  })
  it('no job at all is never stuck', () => expect(stuckReason(facts(), ctx)).toBeNull())
})

describe('the four landing lists', () => {
  const lots = [
    L('p1', facts()), // not started, no job: on no list
    L('p2', facts({ jobs: [job('j2', { created_at: '2026-12-15T12:00:00Z' })] })), // job, nothing booked: ready
    L('p3', facts({ jobs: [job('j3', { created_at: '2026-12-15T12:00:00Z' })], crews: [crew('a', 'sod', { job_id: 'j3', scheduled_date: '2026-12-16', assigned_sub_id: 's1' }), crew('b', 'grade', { job_id: 'j3' })] })), // today + ready (grade)
    L('p4', facts({ jobs: [job('j4', { status: 'complete' })] })), // done, not invoiced
    L('p5', facts({ jobs: [job('j5', { status: 'complete', invoiced: true })] })), // invoiced
    L('p6', facts({ jobs: [job('j6', { created_at: '2026-11-20T12:00:00Z' })], crews: [crew('c', 'sod', { job_id: 'j6', scheduled_date: '2026-12-02' })] })), // behind
    L('p7', facts({ mowing: true, jobs: [job('j7', { status: 'complete' })] })), // mowing: done work not invoiced still listed
  ]
  const l = buildLanding(lots, ctx)
  it('ready but not scheduled', () => {
    expect(l.ready.map((i) => i.propertyId)).toEqual(['p2', 'p3'])
    expect(l.ready[1].detail).toBe('Final grade not scheduled')
    expect(l.ready[0].href).toBe('/ops/jobs/j2')
  })
  it("today's work by crew, an unassigned crew last", () => {
    expect(l.today.map((c) => [c.crewName, c.items.map((i) => `${i.propertyId}:${i.detail}`)])).toEqual([['Green Crew', ['p3:Sod']]])
    const unassigned = buildLanding([L('p8', facts({ jobs: [job('j8')], crews: [crew('d', 'grade', { job_id: 'j8', scheduled_date: '2026-12-16' })] }))], ctx)
    expect(unassigned.today[0].crewName).toBe('No crew assigned yet')
  })
  it('behind or stuck', () => expect(l.stuck.map((i) => [i.propertyId, i.detail])).toEqual([['p6', 'Behind: Sod was due Dec 2']]))
  it('done but not invoiced (mowing lots included: the work is done, the invoice is not)', () => expect(l.doneNotInvoiced.map((i) => i.propertyId)).toEqual(['p4', 'p7']))
  it('a lot with no job taps through to the lot on the board', () => {
    const only = buildLanding([L('p9', facts({ crews: [crew('x', 'sod', { job_id: null, scheduled_date: '2026-12-02' })] }))], ctx)
    expect(only.stuck[0].href).toBe('/ops/developments?customer=c1&development=Oak%20Ridge')
  })
})

describe('the chip row (replaces the four lists on the board)', () => {
  const lots = [
    L('p2', facts({ jobs: [job('j2', { created_at: '2026-12-15T12:00:00Z' })] })),
    L('p3', facts({ jobs: [job('j3', { created_at: '2026-12-15T12:00:00Z' })], crews: [crew('a', 'sod', { job_id: 'j3', scheduled_date: '2026-12-16', assigned_sub_id: 's1' }), crew('b', 'grade', { job_id: 'j3' }), crew('c', 'grade', { job_id: 'j3', scheduled_date: '2026-12-16', assigned_sub_id: 's1' })] })),
    L('p4', facts({ jobs: [job('j4', { status: 'complete' })] })),
    L('p6', facts({ jobs: [job('j6', { created_at: '2026-11-20T12:00:00Z' })], crews: [crew('c', 'sod', { job_id: 'j6', scheduled_date: '2026-12-02' })] })),
  ]
  const chips = landingChips(buildLanding(lots, ctx))
  it('counts lots, in the morning order, in plain words', () => {
    expect(chips.map((c) => c.label)).toEqual(['2 ready to schedule', '1 stuck', '1 today', '1 to invoice'])
  })
  it('a lot on two crews today counts once', () => expect(Array.from(chips[2].propertyIds)).toEqual(['p3']))
  it('each chip carries the lots it counts', () => {
    expect(Array.from(chips[0].propertyIds).sort()).toEqual(['p2', 'p3'])
    expect(Array.from(chips[1].propertyIds)).toEqual(['p6'])
    expect(Array.from(chips[3].propertyIds)).toEqual(['p4'])
  })
  it('an empty board gives four zero chips', () => expect(landingChips(buildLanding([], ctx)).map((c) => c.label)).toEqual(['0 ready to schedule', '0 stuck', '0 today', '0 to invoice']))
  it('only the four chip ids are accepted from the URL', () => {
    expect(isLandingChipId('stuck')).toBe(true)
    expect(isLandingChipId('x')).toBe(false)
    expect(isLandingChipId(undefined)).toBe(false)
  })
})
