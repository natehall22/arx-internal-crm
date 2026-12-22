/** @jest-environment node */
// Today by role (2026-12-22): which catalog cards each role starts with, the owner's per-role settings, and how one loaded card
// becomes one Today number tile (trend from the same report one period earlier, margin against the target).
import { cardsForViewer, dashboardCardByKey, type CardData, type DashboardAudience } from '@/lib/dashboard-cards'
import { roleForAudiences } from '@/lib/dashboard-roles'
import { resolveOrgProfile } from '@/lib/org-profile'
import { TODAY_PRESETS, marginTargetLine, parseTodaySettingsInput, readTodaySettings, todayCardKeys, todayCardsOffered, todayTile } from '@/lib/today-cards'

const features = resolveOrgProfile({ profile: { id: 'roofing', version: 6 } }).features
const viewer = (aud: DashboardAudience[], financials: boolean, books = financials) => ({ audiences: new Set(aud), financials, books })

describe('role → Today cards', () => {
  it('starts each role on the owner-approved cards, every one a real catalog card', () => {
    expect(TODAY_PRESETS.owner).toEqual(['revenue-month', 'profit-month', 'open-pipeline', 'projects-active'])
    expect(TODAY_PRESETS.ops).toEqual(['jobs-today', 'office-not-assigned', 'unpaid-overdue'])
    expect(TODAY_PRESETS.sales).toEqual(['deals-by-stage', 'open-pipeline', 'win-rate'])
    for (const keys of Object.values(TODAY_PRESETS)) for (const k of keys) expect(dashboardCardByKey(k)).toBeDefined()
  })

  it('maps the dashboard audiences to a role; crew, field roles and bookkeepers get none (they keep what they had)', () => {
    expect(roleForAudiences(new Set(['owner']))).toBe('owner')
    expect(roleForAudiences(new Set(['office']))).toBe('ops')
    expect(roleForAudiences(new Set(['sales']))).toBe('sales')
    expect(roleForAudiences(new Set(['crew']))).toBeNull()
    expect(roleForAudiences(new Set())).toBeNull()
    expect(roleForAudiences(new Set(['billing']))).toBeNull()
  })

  it('money cards are cut for an owner without reports:financials, kept with it (the server filter, before anything loads)', () => {
    const wanted = todayCardKeys('owner', readTodaySettings(null)).map((key) => ({ key, goal: null }))
    const without = cardsForViewer(wanted, viewer(['owner'], false), features).map((c) => c.card.key)
    expect(without).not.toContain('revenue-month')
    expect(without).not.toContain('profit-month')
    expect(without).toContain('projects-active')
    const withMoney = cardsForViewer(wanted, viewer(['owner'], true), features).map((c) => c.card.key)
    expect(withMoney).toEqual(TODAY_PRESETS.owner)
  })

  it('office without the books never gets the overdue-invoice dollars', () => {
    const wanted = todayCardKeys('ops', readTodaySettings(null)).map((key) => ({ key, goal: null }))
    expect(cardsForViewer(wanted, viewer(['office'], false, false), features).map((c) => c.card.key)).toEqual(['jobs-today', 'office-not-assigned'])
    expect(cardsForViewer(wanted, viewer(['office', 'billing'], false, true), features).map((c) => c.card.key)).toEqual(TODAY_PRESETS.ops)
  })

  it('offers each role only cards built for its audience (no owner money on sales, no widget, no goal ring)', () => {
    const sales = todayCardsOffered('sales', features).map((c) => c.key)
    expect(sales).toContain('win-rate')
    expect(sales).not.toContain('revenue-month')
    expect(sales).not.toContain('monthly-goal')
    expect(todayCardsOffered('ops', features).map((c) => c.key)).not.toContain('ops-overview')
    for (const role of ['owner', 'ops', 'sales'] as const) expect(parseTodaySettingsInput({ cards: { [role]: TODAY_PRESETS[role] } }, features).ok).toBe(true)
  })
})

describe('no role loses its old Today numbers', () => {
  it('the closer / owner field-sales week is offered as cards on door-knocking companies, never on a lawn company', () => {
    const keys = ['sits-week', 'sales-week', 'inspections-set-week', 'appointments-week']
    for (const role of ['owner', 'sales'] as const) expect(todayCardsOffered(role, features).map((c) => c.key)).toEqual(expect.arrayContaining(keys))
    const lawn = resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 6 }, features: { canvassing: false } }).features
    expect(todayCardsOffered('sales', lawn).map((c) => c.key).filter((k) => keys.includes(k))).toEqual([])
  })
})

describe('the owner’s Today settings', () => {
  it('reads tolerantly: nothing saved = the preset, team status on, no margin target; junk is dropped', () => {
    const t = readTodaySettings({ dashboardCards: { todayCardsOwner: ['open-pipeline', 'nope', 'open-pipeline', 7], todayMarginTarget: 'x', teamStatus: 'off' } })
    expect(t.cards.owner).toEqual(['open-pipeline'])
    expect(t.marginTarget).toBeNull()
    expect(t.teamStatus).toBe(true)
    expect(todayCardKeys('sales', t)).toEqual(TODAY_PRESETS.sales)
    expect(readTodaySettings({ dashboardCards: { teamStatus: false, todayMarginTarget: 35 } })).toMatchObject({ teamStatus: false, marginTarget: 35 })
  })

  it('refuses cards outside the role, duplicates, an empty list, a bad target; null resets', () => {
    expect(parseTodaySettingsInput({ cards: { sales: ['revenue-month'] } }, features).ok).toBe(false)
    expect(parseTodaySettingsInput({ cards: { owner: ['open-pipeline', 'open-pipeline'] } }, features).ok).toBe(false)
    expect(parseTodaySettingsInput({ cards: { owner: [] } }, features).ok).toBe(false)
    expect(parseTodaySettingsInput({ marginTarget: 140 }, features).ok).toBe(false)
    expect(parseTodaySettingsInput({}, features).ok).toBe(false)
    expect(parseTodaySettingsInput({ cards: { owner: ['open-pipeline', 'win-rate'] }, marginTarget: '35', teamStatus: false }, features)).toEqual({ ok: true, set: { todayCardsOwner: ['open-pipeline', 'win-rate'], todayMarginTarget: 35, teamStatus: false } })
    expect(parseTodaySettingsInput({ cards: { ops: null }, marginTarget: null }, features)).toEqual({ ok: true, set: { todayCardsOps: null, todayMarginTarget: null } })
  })
})

describe('one loaded card → one Today tile', () => {
  it('a month card carries the change against the same days last month (computed by code, from the same report)', () => {
    const c: CardData = { kind: 'tile', key: 'revenue-month', label: 'Revenue this month', display: 'money', value: 124580, goal: null, previous: 111232, vs: 'vs Nov 1–21' }
    const t = todayTile(c, { marginTarget: null, href: '/x' })!
    expect(t).toMatchObject({ money: true, value: '$124,580', compare: { current: 124580, previous: 111232, vs: 'vs Nov 1–21' }, href: '/x' })
  })

  it('a failed number is a dash with no trend (never a false 0)', () => {
    const t = todayTile({ kind: 'tile', key: 'revenue-month', label: 'Revenue this month', display: 'money', value: null, goal: null, previous: 10, vs: 'vs Nov 1–2' }, { marginTarget: null })!
    expect(t.value).toBeNull()
    expect(t.compare).toBeUndefined()
  })

  it('Profit and margin is drawn as the margin against the owner’s target', () => {
    const c: CardData = { kind: 'tile', key: 'profit-month', label: 'Profit and margin', display: 'money', value: 4000, goal: null, dialShare: 0.324 }
    expect(todayTile(c, { marginTarget: 35 })).toMatchObject({ label: 'Gross margin', value: '32.4%', hint: 'Target 35% · under target', tone: 'warn' })
    expect(todayTile(c, { marginTarget: 30 })).toMatchObject({ hint: 'Target 30% · on target', tone: 'neutral' })
    expect(todayTile(c, { marginTarget: null })).toMatchObject({ hint: 'No target set' })
    expect(todayTile({ ...c, dialShare: null } as CardData, { marginTarget: 35 })).toMatchObject({ value: null })
    expect(marginTargetLine(null, 35).text).toBe('Target 35%')
  })

  it('a table is its first column added up; a list is its count', () => {
    const lb: CardData = { kind: 'leaderboard', key: 'deals-by-stage', label: 'Deals by stage', columns: [{ key: 'n', label: 'Deals', format: 'count' }], rows: [{ id: 'lead', name: 'No quote sent yet', values: [4] }, { id: 'quote', name: 'Quote sent, not signed', values: [3] }], empty: '', failed: false }
    expect(todayTile(lb, { marginTarget: null })).toMatchObject({ label: 'Pipeline · open deals', value: 7, hint: 'No quote sent yet 4 · Quote sent, not signed 3' })
    expect(todayTile({ ...lb, failed: true } as CardData, { marginTarget: null })!.value).toBeNull()
    expect(todayTile({ kind: 'list', key: 'my-quotes-out', label: 'Quotes', count: 5, rows: [], empty: '', failed: false }, { marginTarget: null })!.value).toBe(5)
  })
})
