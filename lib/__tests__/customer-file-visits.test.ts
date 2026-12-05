import { loadInspectionCompleted, loadInspectionVisits } from '@/lib/customer-file/visit'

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
    expect(await loadInspectionCompleted({} as never, 'o', 'd')).toBe(false)
  })
})
