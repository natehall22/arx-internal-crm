import { buildStages, nextAction } from '@/lib/customer-file/stage'

const base = { inspectionSet: false, hasProposal: false, signed: false, job: null }
const cur = (s: ReturnType<typeof buildStages>) => s.find((x) => x.state === 'current')?.key

describe('a won deal never shows a pre-sale stage', () => {
  it('open deal, no quote: still on the visit (unchanged)', () => {
    const s = buildStages(base)
    expect(cur(s)).toBe('inspection')
    expect(nextAction(s, false)?.label).toBe('Do the inspection')
  })
  it('won + active plan, no quote/job: sold, no current step, no next action', () => {
    const s = buildStages({ ...base, recurring: true })
    expect(s.filter((x) => x.state === 'done').map((x) => x.key)).toEqual(['lead', 'inspection', 'proposal', 'signed', 'scheduled'])
    expect(cur(s)).toBeUndefined()
    expect(nextAction(s, false)).toBeNull()
  })
  it('won, no plan, no job: exactly as before (not changed)', () => {
    const s = buildStages(base)
    expect(cur(s)).toBe('inspection')
    expect(nextAction(s, false)?.label).toBe('Do the inspection')
  })
  it('won roofing deal with a job is unchanged', () => {
    const job = { status: 'scheduled', scheduled: true, completed: false, paid: false, cancelled: false }
    const a = buildStages({ inspectionSet: true, hasProposal: true, signed: true, job })
    const b = buildStages({ inspectionSet: true, hasProposal: true, signed: true, recurring: false, job })
    expect(b).toEqual(a)
  })
  it('recurring flag is ignored when a job exists (output identical)', () => {
    const job = { status: 'scheduled', scheduled: true, completed: false, paid: false, cancelled: false }
    expect(buildStages({ ...base, recurring: true, job })).toEqual(buildStages({ ...base, job }))
  })
  it('won + job, no quote, not signed: unchanged', () => {
    const job = { status: 'scheduled', scheduled: true, completed: false, paid: false, cancelled: false }
    const a = buildStages({ inspectionSet: false, hasProposal: false, signed: false, job })
    expect(a.find((x) => x.key === 'proposal')?.state).not.toBe('done')
    expect(a.find((x) => x.key === 'signed')?.state).not.toBe('done')
  })
})
