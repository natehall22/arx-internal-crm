/** @jest-environment node */
/** Who sees Team Coaching → Crews: the server decides. A company with the clock off has no Crews at all. */
import { crewCoachingAccess } from '@/lib/crew-coaching-access'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { addCrew, emptySeed, ORG, OTHER, type Seed } from '@/lib/test-helpers/crew-company'

let clock = true
let field = false
let board = false
let money: string[] = []
jest.mock('@/lib/org-features', () => ({ loadOrgFeatures: async () => ({ timeTracking: clock, fullReports: true }) }))
jest.mock('@/lib/effective-permissions', () => ({ resolveIsFieldRole: async () => field }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: async () => ({ canJobBoard: board, permissions: { fullAccess: false, permissionNames: new Set(money) } }) }))
jest.mock('@/lib/job-labor-access', () => ({ mayOpenLaborReport: (canJobBoard: boolean) => canJobBoard }))

function seed(): Seed {
  const s = emptySeed()
  addCrew(s, 'one', 'Crew one')
  addCrew(s, 'two', 'Crew two')
  addCrew(s, 'their', 'Their crew', OTHER)
  s.crew_members = [{ org_id: ORG, sub_id: 'two', user_id: 'lead', is_lead: true }]
  return s
}
const ask = (id: string, role: string, s = seed()) => crewCoachingAccess(createFakeDb(s).client as never, { id, role, org_id: ORG } as never)

beforeEach(() => {
  clock = true
  field = false
  board = false
  money = []
})

describe('crew coaching access', () => {
  it('the labor report people see every own crew, and never another company’s', async () => {
    board = true
    expect(await ask('boss', 'operations')).toEqual({ crews: [{ id: 'one', name: 'Crew one' }, { id: 'two', name: 'Crew two' }], only: null, leads: [], withMoney: false, addresses: true })
    money = ['reports:financials']
    expect((await ask('boss', 'owner'))?.withMoney).toBe(true)
  })
  it('a lead who can open the coaching page sees only their crew', async () => {
    expect(await ask('lead', 'sales_manager')).toMatchObject({ only: ['two'], withMoney: false, addresses: false })
  })
  it('nobody else: no crew led, a field role, the clock off, or no own crew', async () => {
    expect(await ask('someone', 'sales_manager')).toBeNull()
    board = true
    field = true
    expect(await ask('lead', 'sales_manager')).toBeNull()
    field = false
    clock = false
    expect(await ask('boss', 'owner')).toBeNull()
    clock = true
    expect(await ask('boss', 'owner', emptySeed())).toBeNull()
  })
})
