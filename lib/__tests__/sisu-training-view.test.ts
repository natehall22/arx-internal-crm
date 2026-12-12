/** @jest-environment node */
// Sisu → Training data scope (loadSisuTrainingView): field roles see only themselves; admin/owner/operations or a super
// admin see the whole company; people with reports (manager_user_id chain) see those reports; everyone else only
// themselves; never another company's rows; any failure hides the section.

import { loadSisuTrainingView } from '@/lib/training-progress-db'

type Row = Record<string, unknown>
let tables: Record<string, Row[]> = {}
let missingTable = false
const queried: string[] = []

function query(table: string) {
  let rows = [...(tables[table] ?? [])]
  const orderKeys: string[] = []
  const q: any = {
    select: () => q,
    eq: (c: string, v: unknown) => { queried.push(`${table}.${c}=${String(v)}`); rows = rows.filter((r) => r[c] === v); return q },
    in: (c: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[c])); return q },
    or: (expr: string) => {
      const parts = expr.split(',').map((p) => p.split('.eq.'))
      rows = rows.filter((r) => parts.some(([c, v]) => r[c] === v))
      return q
    },
    order: (c: string) => { orderKeys.push(c); return q },
    range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }),
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve(
        missingTable && table === 'rep_training_progress'
          ? { data: null, error: { code: '42P01', message: 'relation "rep_training_progress" does not exist' } }
          : { data: rows, error: null }
      ).then(res, rej),
  }
  return q
}
const admin = { from: (t: string) => query(t) } as any

const ORG = 'org-1'
const OTHER = 'org-2'
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const SETTER = id(1) // team A, field role
const MATE = id(2) // team A
const OTHER_TEAM = id(3) // team B
const MANAGER = id(4) // sales_manager of team A
const ADMIN = id(5)
const GONE = id(6) // deactivated, team A
const FOREIGN = id(7) // another company
const CUSTOM_SETTER = id(8) // custom role named "Door Setter", team A
const CLOSER = id(9) // sales_rep on team A with teammates in training, but nobody reports to them

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
const progress = (org: string, user: string, days: number[], quiz: Row = {}, updated_at = '2026-12-10T22:30:00.000Z') => ({ org_id: org, user_id: user, days, checks: {}, quiz, updated_at })

beforeEach(() => {
  missingTable = false
  queried.length = 0
  tables = {
    orgs: [{ id: ORG, timezone: 'America/Chicago' }, { id: OTHER, timezone: 'UTC' }],
    teams: [],
    custom_roles: [{ id: 'cr-setter', org_id: ORG, name: 'Door Setter', display_name: 'Door Setter' }],
    users: [
      { id: SETTER, org_id: ORG, full_name: 'Sam Setter', team_id: 'A', active: true, manager_user_id: MANAGER },
      { id: MATE, org_id: ORG, full_name: 'Mia Mate', team_id: 'A', active: true, manager_user_id: MANAGER },
      { id: OTHER_TEAM, org_id: ORG, full_name: 'Otto Other', team_id: 'B', active: true },
      { id: MANAGER, org_id: ORG, full_name: 'Max Manager', team_id: 'A', active: true },
      { id: ADMIN, org_id: ORG, full_name: 'Ada Admin', team_id: null, active: true },
      { id: GONE, org_id: ORG, full_name: 'Gus Gone', team_id: 'A', active: false, manager_user_id: MANAGER },
      { id: FOREIGN, org_id: OTHER, full_name: 'Fay Foreign', team_id: 'A', active: true },
      { id: CUSTOM_SETTER, org_id: ORG, full_name: 'Cy Custom', team_id: 'A', active: true, manager_user_id: MATE },
      { id: CLOSER, org_id: ORG, full_name: 'Cal Closer', team_id: 'A', active: true, manager_user_id: null },
      // Another company's person who names MANAGER as their manager: must still never show.
      { id: id(0), org_id: OTHER, full_name: 'Zed Elsewhere', team_id: 'A', active: true, manager_user_id: MANAGER },
    ],
    rep_training_progress: [
      progress(ORG, SETTER, [1, 2, 3], { '1': true, '2': true }),
      progress(ORG, MATE, ALL_DAYS, Object.fromEntries(ALL_DAYS.map((d) => [String(d), true]))),
      progress(ORG, OTHER_TEAM, ALL_DAYS),
      progress(ORG, GONE, [1]),
      progress(ORG, CUSTOM_SETTER, [1]),
      progress(OTHER, FOREIGN, [1, 2]),
      progress(OTHER, id(0), [1]),
      progress(ORG, CLOSER, [1, 2]),
    ],
    rpt_sales: [
      { org_id: ORG, opportunity_id: 'o1', contract_id: 'c1', closer_user_id: MATE, setter_user_id: null, signed_at: '2026-12-05T15:00:00Z' },
      // OTHER_TEAM's only "sale" is in another company: must not count, so they are not graduated.
      { org_id: OTHER, opportunity_id: 'o2', contract_id: 'c2', closer_user_id: OTHER_TEAM, setter_user_id: null, signed_at: '2026-12-05T15:00:00Z' },
    ],
  }
})

const viewer = (user: string, role: string, extra: Row = {}) => ({ id: user, org_id: ORG, role, custom_role_id: null, ...extra })
const names = (v: Awaited<ReturnType<typeof loadSisuTrainingView>>) => (v.trainees ?? []).map((t) => t.name)

describe('loadSisuTrainingView scope', () => {
  it('a field role (setter) sees only their own card, never a list, even with teammates in progress', async () => {
    const v = await loadSisuTrainingView(admin, viewer(SETTER, 'setter'))
    expect(v.self).toEqual({ currentDay: 4, quizzesPassed: 2, allDaysDone: false, graduated: false })
    expect(v.trainees).toBeNull()
    expect(queried).toContain(`rep_training_progress.user_id=${SETTER}`)
  })

  it('a custom role NAMED like a field role is a field role too (self only)', async () => {
    const v = await loadSisuTrainingView(admin, viewer(CUSTOM_SETTER, 'custom', { custom_role_id: 'cr-setter' }))
    expect(v.self).toMatchObject({ currentDay: 2 })
    expect(v.trainees).toBeNull()
  })

  it('a manager sees their direct and indirect reports (manager_user_id chain), active people only, not the rest of the team', async () => {
    const v = await loadSisuTrainingView(admin, viewer(MANAGER, 'sales_manager'))
    expect(v.self).toBeNull()
    // Cy reports to Mia who reports to Max (indirect); Cal is on the team but not under Max; Gus is deactivated; Zed is another company.
    expect(names(v)).toEqual(['Cy Custom', 'Mia Mate', 'Sam Setter'])
  })

  it('reads the hierarchy ONCE (no per-row walk), and a cycle in a deep chain neither loops nor widens scope', async () => {
    // A 60-deep chain under MANAGER whose bottom points back up into the chain (a cycle), plus a trainee at depth 10 and
    // one at depth 40 (past the 24-level cap, so not shown).
    const cid = (i: number) => `c0000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    const chain = Array.from({ length: 60 }, (_, i) => cid(i))
    chain.forEach((c, i) => tables.users.push({ id: c, org_id: ORG, full_name: `Chain ${String(i).padStart(2, '0')}`, active: true, manager_user_id: i === 0 ? MANAGER : chain[i - 1] }))
    // Cycle through the viewer: MANAGER → c0 → … → c59 → MANAGER (a down-walk from MANAGER loops without a visited set).
    tables.users.find((u) => u.id === MANAGER)!.manager_user_id = cid(59)
    tables.rep_training_progress.push(progress(ORG, cid(9), [1]), progress(ORG, cid(39), [1]))
    const v = await loadSisuTrainingView(admin, viewer(MANAGER, 'sales_manager'))
    expect(names(v)).toEqual(['Chain 09', 'Cy Custom', 'Mia Mate', 'Sam Setter'])
    // users read twice in total: the hierarchy once, the names once — never once per row.
    expect(queried.filter((q) => q.startsWith('users.org_id=')).length).toBe(2)
  })

  it('a closer with teammates in training but no reports sees only their own card', async () => {
    const v = await loadSisuTrainingView(admin, viewer(CLOSER, 'sales_rep'))
    expect(v.self).toMatchObject({ currentDay: 3 })
    expect(v.trainees).toBeNull()
  })

  it('a super admin with a non-admin role still sees the whole company', async () => {
    const v = await loadSisuTrainingView(admin, viewer(CLOSER, 'sales_rep', { is_super_admin: true, active: true }))
    expect(names(v)).toEqual(['Cal Closer', 'Cy Custom', 'Mia Mate', 'Otto Other', 'Sam Setter'])
  })

  it("an admin sees every trainee in the company, never another company's", async () => {
    const v = await loadSisuTrainingView(admin, viewer(ADMIN, 'admin'))
    expect(names(v)).toEqual(['Cal Closer', 'Cy Custom', 'Mia Mate', 'Otto Other', 'Sam Setter'])
    expect(names(v)).not.toContain('Fay Foreign')
    expect(names(v)).not.toContain('Zed Elsewhere')
    expect(queried).toContain(`rep_training_progress.org_id=${ORG}`)
    const mia = v.trainees!.find((t) => t.name === 'Mia Mate')!
    expect(mia).toMatchObject({ currentDay: null, quizzesPassed: 10, graduated: true, hasSale: true })
    // Company zone (Chicago), not UTC: 22:30Z is 4:30 PM there.
    expect(mia.lastActive).toBe('Thu, Dec 10 at 4:30 PM')
    // All days done but the only sale is another company's → not graduated.
    expect(v.trainees!.find((t) => t.name === 'Otto Other')).toMatchObject({ allDaysDone: true, hasSale: false, graduated: false })
  })

  it("a viewer in the other company never sees this company's rows", async () => {
    const v = await loadSisuTrainingView(admin, { id: FOREIGN, org_id: OTHER, role: 'admin', custom_role_id: null })
    expect(v.self).toMatchObject({ currentDay: 3 })
    expect(names(v)).toEqual(['Fay Foreign', 'Zed Elsewhere'])
  })

  it('nothing to show → hidden (no card, no list)', async () => {
    tables.rep_training_progress = []
    expect(await loadSisuTrainingView(admin, viewer(MANAGER, 'sales_manager'))).toEqual({ self: null, trainees: null })
  })

  it('table not there yet → hidden, never throws', async () => {
    missingTable = true
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await loadSisuTrainingView(admin, viewer(ADMIN, 'admin'))).toEqual({ self: null, trainees: null })
    warn.mockRestore()
  })
})
