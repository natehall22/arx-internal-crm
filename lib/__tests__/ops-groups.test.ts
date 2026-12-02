import fs from 'fs'
import path from 'path'

import { isJobToSchedule, JOBS_TO_SCHEDULE_STATUSES, AWAITING_PAYMENT_STATUS } from '@/lib/job-queue-rules'
import { jobNextStepGap } from '@/lib/job-catch-up'
import { JOB_STATUSES } from '@/lib/job-status'
import { effectiveOwnerId } from '@/lib/job-catch-up'
import { WORK_BOARD_TARGET_DEFAULTS, workClock, WORK_GROUPS, groupWorkJobs, isPaidUp, isRecentDone, isStuck, jobGroup, ownerInitials, parseWorkBoardTargets, rowAging } from '@/lib/ops-groups'
import { jobStage } from '@/lib/ops-stages'

type J = Parameters<typeof jobGroup>[0] & { id: string; sale_date: string | null; completed_at: string | null }
let n = 0
const job = (status: string, o: Partial<J> = {}): J =>
  ({ id: `j${++n}`, status, scheduled_date: null, assigned_crew: null, assigned_sub: null, catch_up: null, sale_amount: 10000, collected_cents: 0, allow_close_with_balance: null, close_balance_by: null, invoice_tax_cents: null, tm_invoiced_cents: null, tm_pending: null, sale_date: '2026-11-01', started_at: null, completed_at: null, materials_status: 'not_ordered', ...o }) as J

const TZ = 'America/New_York'
const TODAY = '2026-12-02'
const CLOCK = { todayYmd: TODAY, timeZone: TZ }
const crew = { id: 's', company_name: 'Crew' } as never

// A job in every status and every group, incl. four lots (same stage), no-materials, on hold in each resume stage, an unknown status.
const fixture = (): J[] => [
  ...JOB_STATUSES.map((s) => job(s, { scheduled_date: s === 'scheduled' ? '2026-12-04' : null, assigned_sub: s === 'scheduled' ? crew : null })),
  job('sold'), job('sold'), job('sold'), job('sold'),
  job('materials', { needs_materials: false }),
  job('sold', { scheduled_date: '2026-12-05' }),
  job('scheduled', { scheduled_date: '2026-12-01' }),
  job('in_progress', { started_at: '2026-11-20', assigned_sub: crew, scheduled_date: '2026-11-20' }),
  job('complete', { completed_at: '2026-11-10' }),
  job('complete', { completed_at: '2026-11-10', collected_cents: 1000000 }),
  job('on_hold', { started_at: '2026-11-20' }),
  job('on_hold', { scheduled_date: '2026-12-09' }),
  job('on_hold', { materials_status: 'ordered' }),
  job('legacy_weird'),
]

describe.each([true, false])('work board groups (materials step %s)', (materialsOn) => {
  it('every non-cancelled job is in exactly one group; cancelled in none', () => {
    const jobs = fixture()
    const groups = groupWorkJobs(jobs, materialsOn)
    const ids = groups.flatMap((g) => g.jobs.map((j) => (j as J).id))
    const expected = jobs.filter((j) => j.status !== 'cancelled').map((j) => (j as J).id)
    expect([...ids].sort()).toEqual([...expected].sort())
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('there are exactly the five groups, in order, and each group holds only its own jobs', () => {
    const groups = groupWorkJobs(fixture(), materialsOn)
    expect(groups.map((g) => g.key)).toEqual(['to_schedule', 'scheduled', 'in_progress', 'to_collect', 'done'])
    expect(groups.map((g) => g.key)).toEqual(WORK_GROUPS.map((g) => g.key))
    for (const g of groups) for (const j of g.jobs) expect(jobGroup(j, materialsOn)).toBe(g.key)
  })

  it('a paused job sits in the stage it resumes to (started, dated, ordered, else sold)', () => {
    expect(jobGroup(job('on_hold', { started_at: '2026-11-20' }), materialsOn)).toBe('in_progress')
    expect(jobGroup(job('on_hold', { scheduled_date: '2026-12-09' }), materialsOn)).toBe('scheduled')
    expect(jobGroup(job('on_hold'), materialsOn)).toBe('to_schedule')
  })

  it('every open job has exactly one old-board stage (one stage rule)', () => {
    const open = fixture().filter((j) => j.status !== 'cancelled' && j.status !== 'collected')
    for (const j of open) expect(typeof jobStage(j, materialsOn)).toBe('string')
  })
})

describe('one stage rule honours "no materials step"', () => {
  it('a materials-status job with needs_materials false is in Sold', () => {
    const j = job('materials', { needs_materials: false })
    expect(jobStage(j, true)).toBe('sold')
  })
})

describe("agrees with Today's Needs doing (lib/today.ts)", () => {
  it('Sold / To schedule holds exactly the jobs-to-schedule rule (sold / materials, no date)', () => {
    for (const s of JOB_STATUSES.filter((x) => x !== 'on_hold')) {
      for (const date of [null, '2026-12-05']) {
        const j = job(s, { scheduled_date: date })
        if (isJobToSchedule(j)) expect(jobGroup(j, true)).toBe('to_schedule')
        else expect(jobGroup(j, true)).not.toBe('to_schedule')
      }
    }
  })
  it('To collect is a complete job; a paid one is flagged (paid), not a separate group', () => {
    expect(jobGroup(job(AWAITING_PAYMENT_STATUS), true)).toBe('to_collect')
    const paid = job(AWAITING_PAYMENT_STATUS, { collected_cents: 1000000 })
    expect(jobGroup(paid, true)).toBe('to_collect')
    expect(isPaidUp(paid)).toBe(true)
    expect(isPaidUp(job(AWAITING_PAYMENT_STATUS))).toBe(false)
  })
  it('lib/today.ts queries with the same constants (no second copy of the rule)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'today.ts'), 'utf8')
    expect(src).toContain('JOBS_TO_SCHEDULE_STATUSES')
    expect(src).toContain('AWAITING_PAYMENT_STATUS')
    expect(src).not.toMatch(/\.in\('status', \['sold', 'materials'\]\)\.is\('scheduled_date', null\)/)
    expect([...JOBS_TO_SCHEDULE_STATUSES]).toEqual(['sold', 'materials'])
  })
})

describe('aging and stuck', () => {
  it('to schedule: slow at half the stuck-after days, stuck at it; the chip says the word', () => {
    const at = (sold: string) => rowAging(job('sold', { sale_date: sold }) as never, 'to_schedule', CLOCK)
    expect([at('2026-12-01').level, at('2026-11-29').level, at('2026-11-25').level]).toEqual(['none', 'amber', 'red'])
    expect(at('2026-11-29').label).toBe('3 days · Slow')
    expect(at('2026-11-25').label).toBe('7 days · Stuck')
  })
  it('to collect: stuck after 14 days by default', () => {
    const at = (done: string) => rowAging(job('complete', { completed_at: done }) as never, 'to_collect', CLOCK).level
    expect([at('2026-11-30'), at('2026-11-25'), at('2026-11-18')]).toEqual(['none', 'amber', 'red'])
  })
  it('scheduled: a passed date is stuck; a future one has no age; on hold is never aged', () => {
    expect(rowAging(job('scheduled', { scheduled_date: '2026-12-01' }) as never, 'scheduled', CLOCK)).toMatchObject({ level: 'red', days: 1 })
    expect(rowAging(job('scheduled', { scheduled_date: '2026-12-09' }) as never, 'scheduled', CLOCK).level).toBe('none')
    expect(rowAging(job('on_hold', { sale_date: '2026-01-01' }) as never, 'to_schedule', CLOCK).level).toBe('none')
  })
  it('stuck = red age, or catch-up / missing date or crew; never on hold or done', () => {
    const t = WORK_BOARD_TARGET_DEFAULTS
    expect(isStuck(job('sold', { sale_date: '2026-11-01' }), 'to_schedule', CLOCK, t)).toBe(true)
    expect(isStuck(job('sold', { sale_date: '2026-12-01' }), 'to_schedule', CLOCK, t)).toBe(false)
    expect(isStuck(job('scheduled', { scheduled_date: '2026-12-09' }), 'scheduled', CLOCK, t)).toBe(true) // no crew
    expect(isStuck(job('in_progress', { started_at: '2026-12-01T15:00:00Z' }), 'in_progress', CLOCK, t)).toBe(false) // a started job is judged by age, not by a missing date
    expect(isStuck(job('on_hold', { sale_date: '2026-01-01' }), 'to_schedule', CLOCK, t)).toBe(false)
    expect(jobNextStepGap(job('sold', { catch_up: { stuck: true, reasons: ['Permit pending'] } as never }))).toBe('Permit pending')
  })
  it('most overdue first inside a group; scheduled by date', () => {
    const jobs = [job('sold', { sale_date: '2026-12-01' }), job('sold', { sale_date: '2026-11-01' }), job('sold', { sale_date: '2026-11-29' })]
    const g = groupWorkJobs(jobs, true, { clock: CLOCK })[0].jobs.map((j) => (j as J).sale_date)
    expect(g).toEqual(['2026-11-01', '2026-11-29', '2026-12-01'])
  })
  it('company targets: whole days 1-365 are used; anything else falls back to the default for that stage', () => {
    expect(parseWorkBoardTargets({ to_schedule: 3 })).toEqual({ ...WORK_BOARD_TARGET_DEFAULTS, to_schedule: 3 })
    expect(parseWorkBoardTargets({ to_schedule: 0, in_progress: 1.5, to_collect: 'x' })).toEqual(WORK_BOARD_TARGET_DEFAULTS)
    expect(parseWorkBoardTargets(null)).toEqual(WORK_BOARD_TARGET_DEFAULTS)
  })
  it('Done keeps the last 30 days; older are found by search', () => {
    expect(isRecentDone({ status: 'complete' as const, completed_at: '2026-11-10T12:00:00Z', sale_date: null }, CLOCK)).toBe(true)
    expect(isRecentDone({ status: 'complete' as const, completed_at: '2026-10-01T12:00:00Z', sale_date: null }, CLOCK)).toBe(false)
  })
  it('a collected job is dated by when it was paid up (last payment / forced close), not when the work finished', () => {
    const old = { status: 'collected' as const, completed_at: '2026-09-01T12:00:00Z', sale_date: null }
    expect(isRecentDone(old, CLOCK)).toBe(false)
    expect(isRecentDone({ ...old, last_payment_at: '2026-11-10T12:00:00Z' }, CLOCK)).toBe(true)
    expect(isRecentDone({ ...old, close_balance_at: '2026-11-10T12:00:00Z', last_payment_at: '2026-09-02T12:00:00Z' }, CLOCK)).toBe(true)
  })
})

describe("the company's day (DST), not a UTC slice", () => {
  const stage = (completed_at: string, today: string) => rowAging(job('complete', { completed_at }) as never, 'to_collect', workClock(new Date(`${today}T17:00:00Z`), TZ), { ...WORK_BOARD_TARGET_DEFAULTS, to_collect: 2 })
  it('March (clocks go forward): a 11:30 PM EDT finish on Mar 8 is Mar 8, two days before Mar 10 (UTC says Mar 9)', () => {
    const a = stage('2026-03-09T03:30:00Z', '2026-03-10')
    expect(a.days).toBe(2)
    expect(a.level).toBe('red')
  })
  it('March: a 9 PM EST finish the night before the change (Mar 7, 02:00Z Mar 8) is Mar 7', () => {
    expect(stage('2026-03-08T02:00:00Z', '2026-03-10').days).toBe(3)
  })
  it('November (clocks go back): a 11:30 PM EST finish on Nov 1 is Nov 1, two days before Nov 3 (UTC says Nov 2)', () => {
    const a = stage('2026-11-02T04:30:00Z', '2026-11-03')
    expect(a.days).toBe(2)
    expect(a.level).toBe('red')
  })
  it('November: an 11:30 PM EDT finish on Oct 31 (Nov 1 03:30Z) is Oct 31', () => {
    expect(stage('2026-11-01T03:30:00Z', '2026-11-03').days).toBe(3)
  })
  it('"today" is the company\'s day too: 9 PM EDT is still that day, not the next UTC day', () => {
    expect(workClock(new Date('2026-12-03T02:00:00Z'), TZ).todayYmd).toBe('2026-12-02')
  })
})

describe('a finished job with nothing to collect', () => {
  it('no sale amount and not billed by the hour (a lot job) is Done, never To collect', () => {
    expect(jobGroup(job('complete', { sale_amount: null }), true)).toBe('done')
    expect(jobGroup(job('complete', { sale_amount: 0 }), true)).toBe('done')
  })
  it('an hourly (time & materials) job with nothing invoiced yet still waits to be collected', () => {
    expect(jobGroup(job('complete', { sale_amount: null, tm_invoiced_cents: 0, tm_pending: true }), true)).toBe('to_collect')
  })
  it('a priced job (every ARX job) is unchanged: To collect, paid or not', () => {
    expect(jobGroup(job('complete'), true)).toBe('to_collect')
    expect(jobGroup(job('complete', { collected_cents: 1000000 }), true)).toBe('to_collect')
  })
  it("a forced 'close with a balance' counts as paid (the board reads the same flags Today does)", () => {
    expect(isPaidUp(job('complete', { allow_close_with_balance: true, close_balance_by: 'u1' }))).toBe(true)
  })
})

describe('needs-a-next-step gap on a multi-trade non-roofing job', () => {
  it("a job whose date / sub were derived from its earliest crew (deriveJobSchedule) is not flagged; only a scheduled job with no crew is", () => {
    expect(jobNextStepGap(job('scheduled', { scheduled_date: '2026-12-09', assigned_sub: crew }))).toBe(null)
    expect(jobNextStepGap(job('scheduled', { scheduled_date: '2026-12-09' }))).toBe('No crew assigned')
    expect(jobNextStepGap(job('in_progress', { assigned_sub: null }))).toBe(null)
  })
})

describe('job owner', () => {
  it("is the job's own, else the company default, else nobody", () => {
    expect(effectiveOwnerId({ owner_user_id: 'a' }, 'd')).toBe('a')
    expect(effectiveOwnerId({ owner_user_id: null }, 'd')).toBe('d')
    expect(effectiveOwnerId({}, null)).toBe(null)
  })
  it('initials', () => {
    expect(ownerInitials('Steve Potts')).toBe('SP')
    expect(ownerInitials('Dana')).toBe('DA')
    expect(ownerInitials(null)).toBe('?')
  })
})
