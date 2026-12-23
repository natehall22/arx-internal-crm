/** @jest-environment node */
import {
  GOAL_TYPES,
  SCOREBOARD_CARD_KEY,
  goalShare,
  keepHidden,
  monthGoalsFromWeekly,
  parseLayoutInput,
  parseRoleSettingsInput,
  presetCardKeys,
  readDashboardRoleSettings,
  readUserLayout,
  repGoalGap,
  resolveLayout,
  roleForAudiences,
  type IncentiveGoalRow,
} from '@/lib/dashboard-roles'
import { dashboardCardByKey, isDashboardCard } from '@/lib/dashboard-cards'
import { resolveOrgProfile } from '@/lib/org-profile'

const roofing = resolveOrgProfile({ profile: { id: 'roofing', version: 6 } }).features
const lawn = resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 6 } }).features

describe('presets: each role starts on its standard set', () => {
  it('someone who chose the Ops view gets the operations dashboard first, whatever their role', () => {
    expect(presetCardKeys('owner', roofing, { opsView: true })[0]).toBe('ops-overview')
    expect(presetCardKeys('ops', roofing, { opsView: true }).filter((k) => k === 'ops-overview')).toHaveLength(1)
    expect(presetCardKeys('sales', roofing)).not.toContain('ops-overview')
  })
  it('every preset key is a real dashboard card (or the scoreboard)', () => {
    for (const role of ['owner', 'ops', 'sales'] as const) for (const f of [roofing, lawn]) {
      for (const k of presetCardKeys(role, f)) {
        if (k === SCOREBOARD_CARD_KEY) continue
        const c = dashboardCardByKey(k)
        expect(c && isDashboardCard(c)).toBe(true)
      }
    }
  })
  it('owner: KPI strip first, then goal, profit, ranked reps, who owes you, the scoreboard, then the numbers Today no longer repeats', () => {
    // 2026-12-23: the cockpit charts right under the numbers, then what moved off Today (Financial performance, Billed this month).
    expect(presetCardKeys('owner', roofing)).toEqual(['dollars-sold-month', 'open-pipeline', 'win-rate', 'collected-month', 'production-progress', 'work-distribution', 'financial-performance', 'revenue-month', 'profit-month', 'monthly-goal', 'sold-by-rep-month', 'ar-aging', SCOREBOARD_CARD_KEY, 'projects-active', 'sits-week', 'sales-week', 'inspections-set-week', 'appointments-week'])
  })
  it('ops: money only where Today showed it (moved 2026-12-23, each behind its own gate), the scoreboard OFF, and the day follows the company', () => {
    const job = presetCardKeys('ops', roofing)
    const visits = presetCardKeys('ops', lawn)
    expect(job).toEqual(expect.arrayContaining(['jobs-today', 'jobs-done-week', 'production-progress', 'job-hours', 'ops-overview']))
    // "Needs you" lives on Today, never twice.
    expect(job).not.toContain('needs-you')
    expect(job).not.toContain('office-crews-today')
    expect(visits).toEqual(expect.arrayContaining(['office-crews-today', 'visits-done-week']))
    // Today showed office staff these money cards (each still behind its own gate: books / reports:financials); no other.
    const TODAY_OPS_MONEY = ['unpaid-overdue', 'billed-7d', 'financial-performance']
    for (const k of [...job, ...visits]) if (dashboardCardByKey(k)?.money) expect(TODAY_OPS_MONEY).toContain(k)
    expect(job).not.toContain(SCOREBOARD_CARD_KEY)
  })
  it('sales: own numbers, today, deals by stage, goal ring, scoreboard ON', () => {
    // the rep's own pay this week (classic "Estimated pay") is on by default
    expect(presetCardKeys('sales', roofing)).toEqual(['dollars-sold-month', 'win-rate', 'quotes-sent-week', 'won-vs-lost', 'monthly-goal', 'classic-pay', 'my-appointments-today', 'deals-by-stage', 'my-quotes-out', SCOREBOARD_CARD_KEY, 'sits-week', 'sales-week', 'inspections-set-week', 'appointments-week'])
  })
  it('role from audiences: owner > office > sales; crew / billing only / nothing = no preset', () => {
    expect(roleForAudiences(new Set(['owner', 'office']))).toBe('owner')
    expect(roleForAudiences(new Set(['office', 'sales']))).toBe('ops')
    expect(roleForAudiences(new Set(['sales']))).toBe('sales')
    expect(roleForAudiences(new Set(['crew']))).toBeNull()
    expect(roleForAudiences(new Set(['billing']))).toBeNull()
    expect(roleForAudiences(new Set())).toBeNull()
  })
})

describe('a person’s own layout: save, load, reset, and never more than allowed', () => {
  const allowed = new Set(['win-rate', 'dollars-sold-month', 'monthly-goal', SCOREBOARD_CARD_KEY])
  it('nothing saved = the preset, cut to what the viewer may see', () => {
    expect(resolveLayout('sales', null, allowed, roofing)).toEqual({ cards: ['dollars-sold-month', 'win-rate', 'monthly-goal', SCOREBOARD_CARD_KEY], custom: false })
  })
  it('a saved layout is read in its order; one saved for ANOTHER role is ignored', () => {
    const prefs = { dashboardLayout: { role: 'sales', cards: ['monthly-goal', 'win-rate', 'win-rate', 7] } }
    expect(readUserLayout(prefs, 'sales')).toEqual({ role: 'sales', cards: ['monthly-goal', 'win-rate'] })
    expect(readUserLayout(prefs, 'owner')).toBeNull()
    expect(readUserLayout({ dashboardLayout: null }, 'sales')).toBeNull() // reset stores null
    expect(readUserLayout(undefined, 'sales')).toBeNull()
  })
  it('a saved key the viewer may NOT see (a money card, a card from another role) is dropped on the server', () => {
    const saved = { role: 'sales' as const, cards: ['profit-month', 'monthly-goal', 'jobs-by-stage', 'win-rate'] }
    expect(resolveLayout('sales', saved, allowed, roofing)).toEqual({ cards: ['monthly-goal', 'win-rate'], custom: true })
  })
  it('hiding every card is honoured (Reset to standard brings them back)', () => {
    expect(resolveLayout('sales', { role: 'sales', cards: [] }, allowed, roofing)).toEqual({ cards: [], custom: true })
  })
  it('saving refuses any card outside the allowed set, duplicates and junk', () => {
    expect(parseLayoutInput({ cards: ['win-rate', SCOREBOARD_CARD_KEY] }, allowed)).toEqual({ ok: true, cards: ['win-rate', SCOREBOARD_CARD_KEY] })
    expect(parseLayoutInput({ cards: ['profit-month'] }, allowed)).toEqual({ ok: false, error: 'That card is not available to you' })
    expect(parseLayoutInput({ cards: ['win-rate', 'win-rate'] }, allowed).ok).toBe(false)
    expect(parseLayoutInput({ cards: 'win-rate' }, allowed).ok).toBe(false)
    expect(parseLayoutInput({ cards: [{ key: 'win-rate' }] }, allowed).ok).toBe(false)
    expect(parseLayoutInput({ cards: [] }, allowed)).toEqual({ ok: true, cards: [] })
  })
  it('saving keeps cards the screen could not show (off-season), in their old place; hidden-by-choice cards stay hidden', () => {
    const shown = new Set(['a', 'b', 'c'])
    // before: a, visits (in-season, not shown now), b ; the person hid c and moved b first
    expect(keepHidden(['a', 'visits-done-week', 'b'], ['b', 'a'], shown)).toEqual(['b', 'a', 'visits-done-week'])
    expect(keepHidden(['visits-done-week', 'a'], ['a'], shown)).toEqual(['visits-done-week', 'a'])
    expect(keepHidden(['a', 'b'], ['a'], shown)).toEqual(['a']) // b was shown and left out = hidden on purpose
  })
  it('the scoreboard can always be re-added once hidden (it stays in the allowed set)', () => {
    const hidden = resolveLayout('owner', { role: 'owner', cards: ['win-rate'] }, allowed, roofing)
    expect(hidden.cards).not.toContain(SCOREBOARD_CARD_KEY)
    expect(parseLayoutInput({ cards: [...hidden.cards, SCOREBOARD_CARD_KEY] }, allowed).ok).toBe(true)
  })
})

describe('company settings: the switch and the goal type per role', () => {
  it('defaults: off, both', () => {
    expect(readDashboardRoleSettings(null)).toEqual({ roleDashboards: false, ownerGoalType: 'both', salesGoalType: 'both' })
    expect(readDashboardRoleSettings({ dashboardCards: { roleDashboards: 'yes', ownerGoalType: 'cash' } })).toEqual({ roleDashboards: false, ownerGoalType: 'both', salesGoalType: 'both' })
  })
  it.each(GOAL_TYPES)('goal type %s is read and accepted', (g) => {
    expect(readDashboardRoleSettings({ dashboardCards: { roleDashboards: true, ownerGoalType: g, salesGoalType: g } })).toEqual({ roleDashboards: true, ownerGoalType: g, salesGoalType: g })
    expect(parseRoleSettingsInput({ salesGoalType: g })).toEqual({ ok: true, set: { salesGoalType: g } })
  })
  it('refuses a bad goal type, a non-boolean switch and an empty save', () => {
    expect(parseRoleSettingsInput({ ownerGoalType: 'revenue' }).ok).toBe(false)
    expect(parseRoleSettingsInput({ roleDashboards: 'on' }).ok).toBe(false)
    expect(parseRoleSettingsInput({}).ok).toBe(false)
  })
})

describe('goals: weekly Sisu goals counted for the month, the owner’s check', () => {
  const g = (user: string, from: string, to: string | null, sales: number | null, dollars: number | null): IncentiveGoalRow => ({ user_id: user, effective_from: from, effective_to: to, weekly_sales_target: sales, weekly_revenue_target: dollars })
  it('a goal in effect all month = weekly / 7 for each day (31 days)', () => {
    expect(monthGoalsFromWeekly([g('a', '2026-01-01', null, 7, 7000)], '2026-12-01', new Set(['a']))).toEqual({ dollars: 31000, sales: 31, people: 1 })
  })
  it('a goal that starts mid-month counts only its days; a newer row replaces the older one from its day', () => {
    expect(monthGoalsFromWeekly([g('a', '2026-12-17', null, 7, null)], '2026-12-01', new Set(['a']))).toEqual({ dollars: null, sales: 15, people: 1 })
    expect(monthGoalsFromWeekly([g('a', '2026-01-01', null, 7, null), g('a', '2026-12-11', null, 14, null)], '2026-12-01', new Set(['a'])).sales).toBe(10 + 21 * 2)
  })
  it('an ended goal stops counting the day after effective_to; February has 28 days', () => {
    expect(monthGoalsFromWeekly([g('a', '2026-01-01', '2026-12-10', 7, null)], '2026-12-01', new Set(['a'])).sales).toBe(10)
    expect(monthGoalsFromWeekly([g('a', '2026-01-01', null, 7, null)], '2027-02-01', new Set(['a'])).sales).toBe(28)
  })
  it('a part-sale goal rounds UP to a whole sale', () => {
    expect(monthGoalsFromWeekly([g('a', '2026-01-01', null, 3, null)], '2026-12-01', new Set(['a'])).sales).toBe(14) // 31 × 3 / 7 = 13.3
  })
  it('only the given (active) people count; no goals at all = blank, never 0', () => {
    const rows = [g('a', '2026-01-01', null, 7, null), g('gone', '2026-01-01', null, 70, null)]
    expect(monthGoalsFromWeekly(rows, '2026-12-01', new Set(['a']))).toEqual({ dollars: null, sales: 31, people: 1 })
    expect(monthGoalsFromWeekly([], '2026-12-01', new Set(['a']))).toEqual({ dollars: null, sales: null, people: 0 })
  })
  it('the gap is flagged only when reps’ goals fall short', () => {
    expect(repGoalGap(190000, 182000)).toEqual({ short: 8000 })
    expect(repGoalGap(100, 120)).toEqual({ short: null })
    expect(repGoalGap(null, 120)).toEqual({ short: null })
    expect(repGoalGap(100, null)).toEqual({ short: null })
  })
  it('the ring share never overfills and is blank with no goal', () => {
    expect(goalShare({ value: 4, goal: 6 })).toBeCloseTo(0.667, 2)
    expect(goalShare({ value: 9, goal: 6 })).toBe(1)
    expect(goalShare({ value: 4, goal: null })).toBeNull()
    expect(goalShare({ value: null, goal: 6 })).toBeNull()
  })
})
