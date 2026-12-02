import fs from 'fs'
import path from 'path'

import { isJobToSchedule, JOBS_TO_SCHEDULE_STATUSES, AWAITING_PAYMENT_STATUS } from '@/lib/job-queue-rules'
import { jobNextStepGap } from '@/lib/job-catch-up'
import { JOB_STATUSES } from '@/lib/job-status'
import { WORK_BOARD_TARGET_DEFAULTS, WORK_GROUPS, groupWorkJobs, jobGroup, nextStepOwner, parseWorkBoardTargets, rowAging, scheduleStrip } from '@/lib/ops-groups'
import { jobStage, stageStrip } from '@/lib/ops-stages'

type J = Parameters<typeof jobGroup>[0] & { id: string; sale_date: string | null; started_at: string | null; completed_at: string | null }
let n = 0
const job = (status: string, o: Partial<J> = {}): J =>
  ({ id: `j${++n}`, status, scheduled_date: null, assigned_crew: null, assigned_sub: null, catch_up: null, sale_amount: 10000, collected_cents: 0, sale_date: '2026-11-01', started_at: null, completed_at: null, ...o }) as J

const TODAY = '2026-12-02'

// A fixture with a job in every status and every group, incl. lots (same stage), a no-materials job, and an unknown status.
const fixture = (): J[] => [
  ...JOB_STATUSES.map((s) => job(s, { scheduled_date: s === 'scheduled' ? '2026-12-04' : null, assigned_sub: s === 'scheduled' ? ({ id: 's', company_name: 'Crew' } as never) : null })),
  job('sold'), job('sold'), job('sold'), job('sold'), // four lots on one development
  job('materials', { needs_materials: false }),
  job('sold', { scheduled_date: '2026-12-05' }),
  job('scheduled', { scheduled_date: '2026-12-01' }), // date passed, no crew
  job('in_progress', { started_at: '2026-11-20', scheduled_date: '2026-11-20', assigned_sub: { id: 's', company_name: 'Crew' } as never }),
  job('complete', { completed_at: '2026-11-10' }),
  job('complete', { completed_at: '2026-11-10', collected_cents: 1000000 }),
  job('legacy_weird'),
]

describe.each([true, false])('work list groups (materials step %s)', (materialsOn) => {
  it('every non-cancelled job is in exactly one group (or Done); cancelled in none', () => {
    const jobs = fixture()
    const { groups, done } = groupWorkJobs(jobs, materialsOn)
    const ids = [...groups.flatMap((g) => g.jobs.map((j) => (j as J).id)), ...done.map((j) => (j as J).id)]
    const expected = jobs.filter((j) => j.status !== 'cancelled').map((j) => (j as J).id)
    expect([...ids].sort()).toEqual([...expected].sort())
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('a group shows only when it holds a job, in the fixed order, and the count is its jobs', () => {
    const { groups } = groupWorkJobs(fixture(), materialsOn)
    const order = WORK_GROUPS.map((g) => g.key as string)
    const keys = groups.map((g) => g.key as string)
    expect(keys).toEqual(order.filter((k) => keys.includes(k)))
    for (const g of groups) {
      expect(g.jobs.length).toBeGreaterThan(0)
      for (const j of g.jobs) expect(jobGroup(j, materialsOn)).toBe(g.key)
    }
  })

  it('the board stage strip counts the same jobs the groups hold (one stage rule)', () => {
    const jobs = fixture()
    const strip = stageStrip(jobs, { materialsOn, catchUpOn: false })
    const open = jobs.filter((j) => j.status !== 'cancelled' && j.status !== 'collected')
    expect(strip.reduce((t, s) => t + s.count, 0)).toBe(open.length)
    for (const t of strip) expect(open.filter((j) => jobStage(j, materialsOn) === t.key)).toHaveLength(t.count)
  })
})

describe('one stage rule honours "no materials step"', () => {
  it('a materials-status job with needs_materials false is in Sold, in the strip and the helper alike', () => {
    const j = job('materials', { needs_materials: false })
    expect(jobStage(j, true)).toBe('sold')
    expect(stageStrip([j], { materialsOn: true, catchUpOn: false }).find((t) => t.key === 'sold')?.count).toBe(1)
    expect(stageStrip([j], { materialsOn: true, catchUpOn: false }).find((t) => t.key === 'materials')?.count).toBe(0)
  })
})

describe('agrees with Today\'s Needs doing (lib/today.ts)', () => {
  it('Needs scheduling is exactly the jobs-to-schedule rule: sold / materials with no date', () => {
    for (const s of JOB_STATUSES) {
      for (const date of [null, '2026-12-05']) {
        const j = job(s, { scheduled_date: date })
        const group = jobGroup(j, true)
        // (a stuck job moves to Needs a next step: the one home it has)
        if (isJobToSchedule(j)) expect(group).toBe('needs_scheduling')
        else expect(group).not.toBe('needs_scheduling')
      }
    }
  })

  it('Waiting on payment is a complete job that is not paid in full', () => {
    expect(jobGroup(job(AWAITING_PAYMENT_STATUS), true)).toBe('waiting_payment')
    expect(jobGroup(job(AWAITING_PAYMENT_STATUS, { collected_cents: 1000000 }), true)).toBe('close_out')
  })

  it('lib/today.ts queries with the same constants (no second copy of the rule)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'today.ts'), 'utf8')
    expect(src).toContain('JOBS_TO_SCHEDULE_STATUSES')
    expect(src).toContain('AWAITING_PAYMENT_STATUS')
    expect(src).not.toMatch(/\.in\('status', \['sold', 'materials'\]\)\.is\('scheduled_date', null\)/)
    expect([...JOBS_TO_SCHEDULE_STATUSES]).toEqual(['sold', 'materials'])
  })

  it('Needs a next step = job catch-up "stuck" (same problems as Needs you) or a started job with no date / no crew', () => {
    expect(jobGroup(job('sold', { catch_up: { stuck: true, reasons: ['Permit pending'] } as never }), true)).toBe('needs_step')
    expect(jobNextStepGap(job('scheduled', { scheduled_date: '2026-12-05' }))).toBe('No crew assigned')
    expect(jobNextStepGap(job('scheduled'))).toBe('No install date')
    expect(jobNextStepGap(job('on_hold', { catch_up: { stuck: true } as never }))).toBe(null)
    expect(jobNextStepGap(job('sold'))).toBe(null)
  })
})

describe('aging', () => {
  it('needs scheduling goes amber at 3 days and red at 7 (defaults)', () => {
    const at = (sold: string) => rowAging(job('sold', { sale_date: sold }) as never, 'needs_scheduling', TODAY).level
    expect([at('2026-12-01'), at('2026-11-29'), at('2026-11-25')]).toEqual(['none', 'amber', 'red'])
  })
  it('waiting on payment goes amber at 7 and red at 14', () => {
    const at = (done: string) => rowAging(job('complete', { completed_at: done }) as never, 'waiting_payment', TODAY).level
    expect([at('2026-11-30'), at('2026-11-25'), at('2026-11-18')]).toEqual(['none', 'amber', 'red'])
  })
  it('a scheduled job whose date has passed is red; a future one has no aging', () => {
    expect(rowAging(job('scheduled', { scheduled_date: '2026-12-01' }) as never, 'scheduled', TODAY)).toMatchObject({ level: 'red', days: 1 })
    expect(rowAging(job('scheduled', { scheduled_date: '2026-12-09' }) as never, 'scheduled', TODAY).level).toBe('none')
  })
  it('inside a group the most overdue job comes first', () => {
    const jobs = [job('sold', { sale_date: '2026-12-01' }), job('sold', { sale_date: '2026-11-01' }), job('sold', { sale_date: '2026-11-29' })]
    const g = groupWorkJobs(jobs, true, { todayYmd: TODAY }).groups[0].jobs.map((j) => (j as J).sale_date)
    expect(g).toEqual(['2026-11-01', '2026-11-29', '2026-12-01'])
  })
  it('company targets: a clean saved pair is used, anything else falls back to the defaults', () => {
    expect(parseWorkBoardTargets({ needs_scheduling: { amber: 1, red: 2 } })).toEqual({ ...WORK_BOARD_TARGET_DEFAULTS, needs_scheduling: { amber: 1, red: 2 } })
    expect(parseWorkBoardTargets({ needs_scheduling: { amber: 9, red: 2 }, waiting_payment: 'x' })).toEqual(WORK_BOARD_TARGET_DEFAULTS)
    expect(parseWorkBoardTargets(null)).toEqual(WORK_BOARD_TARGET_DEFAULTS)
  })
})

describe('owner of the next step and the 14-day strip', () => {
  it('uses the explicit job owner and the crew; says "No owner" only when catch-up knows nobody owns it', () => {
    expect(nextStepOwner({ assigned_crew: null, assigned_sub: { id: 's', company_name: 'Sparky' } as never, catch_up: { ownerKind: 'assigned', owner: 'Steve' } as never })).toBe('Steve · Sparky')
    expect(nextStepOwner({ assigned_crew: null, assigned_sub: null, catch_up: { ownerKind: 'unassigned', owner: 'No owner' } as never })).toBe('No owner')
    expect(nextStepOwner({ assigned_crew: null, assigned_sub: null, catch_up: null })).toBe(null)
  })
  it('counts scheduled jobs per day for today + 13 days', () => {
    const strip = scheduleStrip([{ scheduled_date: '2026-12-02' }, { scheduled_date: '2026-12-02' }, { scheduled_date: '2026-12-15' }, { scheduled_date: '2026-12-16' }], TODAY)
    expect(strip).toHaveLength(14)
    expect(strip[0]).toEqual({ day: '2026-12-02', count: 2 })
    expect(strip[13]).toEqual({ day: '2026-12-15', count: 1 })
  })
})
