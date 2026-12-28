import { buildStages, nextAction, visitSkipped } from '@/lib/customer-file/stage'
import { loadInspectionVisits } from '@/lib/customer-file/visit'

let result: { data: Array<{ status: string | null }> | null; error: unknown }
jest.mock('@/lib/supabase/org-db', () => ({ orgDb: () => ({ from: () => ({ select: () => ({ eq: () => ({ limit: async () => result }) }) }) }) }))

const run = (statuses: Array<string | null>) => { result = { data: statuses.map((status) => ({ status })), error: null }; return loadInspectionVisits({} as never, 'o', 'd') }

describe('deal inspection visits', () => {
  it('a booked appointment counts as started, not completed', async () => expect(await run(['scheduled'])).toEqual({ completed: false, booked: true }))
  it('a completed one is both', async () => expect(await run(['completed'])).toEqual({ completed: true, booked: true }))
  it('cancelled and no-show appointments are neither', async () => expect(await run(['cancelled', 'no_show'])).toEqual({ completed: false, booked: false }))
  it('none = neither', async () => expect(await run([])).toEqual({ completed: false, booked: false }))
  it('a failed read says neither', async () => {
    result = { data: null, error: { message: 'x' } }
    expect(await loadInspectionVisits({} as never, 'o', 'd')).toEqual({ completed: false, booked: false })
  })
})

describe('a visit that never happened is not checked off', () => {
  const past = { outcome: null, hasProposal: true, signed: false, hasJob: false }
  it('is skipped only with no outcome and no live or completed appointment', () => {
    expect(visitSkipped(past)).toBe(true)
    expect(visitSkipped({ ...past, appointmentBooked: true })).toBe(false)
    expect(visitSkipped({ ...past, appointmentCompleted: true })).toBe(false)
    expect(visitSkipped({ ...past, outcome: 'damage_found' })).toBe(false)
    expect(visitSkipped({ ...past, hasProposal: false })).toBe(false)
  })
  it('the step is passed and marked, and the next step is unchanged', () => {
    const steps = buildStages({ inspectionSet: true, inspectionSkipped: true, hasProposal: true, signed: false, job: null })
    expect(steps[1]).toMatchObject({ key: 'inspection', state: 'done', skipped: true })
    expect(steps.filter((s) => s.skipped)).toHaveLength(1)
    expect(nextAction(steps, false)?.label).toBe('Get it signed')
  })
})
