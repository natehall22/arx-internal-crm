/** @jest-environment node */
// Today by role (2026-12-22): which catalog cards each role starts with, the owner's per-role settings, and how one loaded card
// becomes one Today number tile (trend from the same report one period earlier, margin against the target).
import { cardsForViewer, dashboardCardByKey, type CardData, type DashboardAudience } from '@/lib/dashboard-cards'
import { roleForAudiences } from '@/lib/dashboard-roles'
import { resolveOrgProfile } from '@/lib/org-profile'
import { TODAY_HERO_COUNT, todayPreset, marginTargetLine, parseTodaySettingsInput, readTodaySettings, todayCardKeys, todayCardsOffered, todayTile } from '@/lib/today-cards'

const features = resolveOrgProfile({ profile: { id: 'roofing', version: 6 } }).features
const viewer = (aud: DashboardAudience[], financials: boolean, books = financials) => ({ audiences: new Set(aud), financials, books })
import { presetCardKeys } from '@/lib/dashboard-roles'

describe('role → Today cards', () => {
  it('each role starts with four numbers, then the panels', () => {
    expect(todayPreset('owner', undefined)).toEqual(['revenue-month', 'profit-month', 'open-pipeline', 'projects-active', 'financial-performance', 'operations-pulse'])
    expect(todayPreset('ops', undefined)).toEqual(['sales-week', 'jobs-today', 'office-not-assigned', 'unpaid-overdue', 'financial-performance', 'operations-pulse'])
    expect(todayPreset('sales', undefined)).toEqual(['sits-week', 'sales-week', 'open-pipeline', 'win-rate'])
    expect(todayPreset('owner', ['visits-left-today', 'unpaid-invoices', 'billed-week'])).toEqual(['revenue-month', 'profit-month', 'visits-left-today', 'unpaid-count', 'financial-performance', 'operations-pulse'])
    for (const role of ['owner', 'ops', 'sales'] as const) for (const k of todayPreset(role, ['visits-left-today', 'unpaid-invoices', 'billed-week'])) expect(dashboardCardByKey(k)).toBeDefined()
  })

  // The tiles app/today/page.tsx drew before 2026-12-22, per kind and profile: a profile with `today.ownerTiles` showed those to every
  // kind but the setter; otherwise owners and closers saw Sits / Sales / Inspections set / Appointments, office Sales this week.
  const OLD: Record<string, string> = { 'visits-left-today': 'visits-left-today', 'unpaid-invoices': 'unpaid-count', 'billed-week': 'billed-7d' }
  it.each(['roofing', 'lawn_landscape', 'exterior_cleaning', 'home_builder'])('%s: every tile a role had on Today is still on Today or on that role\'s standard Dashboard', (id) => {
    const p = resolveOrgProfile({ profile: { id, version: 6 } })
    const ownerTiles = p.today.ownerTiles
    for (const role of ['owner', 'ops', 'sales'] as const) {
      const old = ownerTiles ? ownerTiles.filter((k) => !(k === 'unpaid-invoices' && role === 'sales')).map((k) => OLD[k]) : role === 'ops' ? ['sales-week'] : ['sits-week', 'sales-week', 'inspections-set-week', 'appointments-week']
      const preset = todayPreset(role, ownerTiles)
      expect(preset.filter((k) => !dashboardCardByKey(k)!.todayPanel)).toHaveLength(TODAY_HERO_COUNT)
      const both = [...preset, ...presetCardKeys(role, p.features)]
      for (const k of old) if (!(k === 'visits-left-today' && !p.features.servicePlans)) expect(both).toContain(k)
      // The owner can save the standard list as it is.
      expect(parseTodaySettingsInput({ cards: { [role]: preset } }, p.features).ok).toBe(true)
    }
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
    expect(withMoney).toEqual(todayPreset('owner', undefined))
  })

  it('office without the books never gets the overdue-invoice dollars', () => {
    const wanted = todayCardKeys('ops', readTodaySettings(null)).map((key) => ({ key, goal: null }))
    expect(cardsForViewer(wanted, viewer(['office'], false, false), features).map((c) => c.card.key)).toEqual(['sales-week', 'jobs-today', 'office-not-assigned', 'operations-pulse'])
    // The books open the overdue dollars, never Financial performance (company money = reports:financials only).
    expect(cardsForViewer(wanted, viewer(['office', 'billing'], false, true), features).map((c) => c.card.key)).toEqual(todayPreset('ops', undefined).filter((k) => k !== 'financial-performance'))
    expect(cardsForViewer(wanted, viewer(['office'], true, true), features).map((c) => c.card.key)).toEqual(todayPreset('ops', undefined))
  })

  it('offers each role only cards built for its audience (no owner money on sales, no widget, no goal ring)', () => {
    const sales = todayCardsOffered('sales', features).map((c) => c.key)
    expect(sales).toContain('win-rate')
    expect(sales).not.toContain('revenue-month')
    expect(sales).not.toContain('monthly-goal')
    expect(todayCardsOffered('ops', features).map((c) => c.key)).not.toContain('ops-overview')
  })
})

describe('the owner’s Today settings', () => {
  it('reads tolerantly: nothing saved = the preset, team status on, no margin target; junk is dropped', () => {
    const t = readTodaySettings({ dashboardCards: { todayCardsOwner: ['open-pipeline', 'nope', 'open-pipeline', 7], todayMarginTarget: 'x', teamStatus: 'off' } })
    expect(t.cards.owner).toEqual(['open-pipeline'])
    expect(t.marginTarget).toBeNull()
    expect(t.teamStatus).toBe(true)
    expect(todayCardKeys('sales', t)).toEqual(todayPreset('sales', undefined))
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
    const c: CardData = { kind: 'tile', key: 'revenue-month', label: 'Billed this month', display: 'money', value: 124580, goal: null, previous: 111232, vs: 'vs Nov 1–21' }
    const t = todayTile(c, { marginTarget: null, href: '/x' })!
    expect(t).toMatchObject({ money: true, value: '$124,580', compare: { current: 124580, previous: 111232, vs: 'vs Nov 1–21' }, href: '/x' })
  })

  it('a failed number is a dash with no trend (never a false 0)', () => {
    const t = todayTile({ kind: 'tile', key: 'revenue-month', label: 'Billed this month', display: 'money', value: null, goal: null, previous: 10, vs: 'vs Nov 1–2' }, { marginTarget: null })!
    expect(t.value).toBeNull()
    expect(t.compare).toBeUndefined()
  })

  it('Profit and margin is drawn as the margin against the owner’s target', () => {
    const c: CardData = { kind: 'tile', key: 'profit-month', label: 'Profit and margin', display: 'money', value: 4000, goal: null, dialShare: 0.324 }
    expect(todayTile(c, { marginTarget: 35 })).toMatchObject({ label: 'Gross margin', value: '32.4%', hint: 'Goal 35%', tone: 'warn' })
    expect(todayTile(c, { marginTarget: 30 })).toMatchObject({ hint: 'Goal 30%', tone: 'neutral' })
    expect(todayTile(c, { marginTarget: null })).toMatchObject({ hint: 'No target set' })
    expect(todayTile({ ...c, dialShare: null } as CardData, { marginTarget: 35 })).toMatchObject({ value: null })
    expect(marginTargetLine(null, 35).text).toBe('Goal 35%')
  })

  it('a table is its first column added up; a list is its count', () => {
    const lb: CardData = { kind: 'leaderboard', key: 'deals-by-stage', label: 'Deals by stage', columns: [{ key: 'n', label: 'Deals', format: 'count' }], rows: [{ id: 'lead', name: 'No quote yet', values: [4] }, { id: 'quote', name: 'Quoted, not signed', values: [3] }], empty: '', failed: false }
    expect(todayTile(lb, { marginTarget: null })).toMatchObject({ label: 'Pipeline · open deals', value: 7, hint: 'No quote yet 4 · Quoted, not signed 3' })
    expect(todayTile({ ...lb, failed: true } as CardData, { marginTarget: null })!.value).toBeNull()
    expect(todayTile({ kind: 'list', key: 'my-quotes-out', label: 'Quotes', count: 5, rows: [], empty: '', failed: false }, { marginTarget: null })!.value).toBe(5)
  })
})

describe('phone wording', () => {
  it('quotes out says "N not signed" on a phone, the full line elsewhere', () => {
    const card = (sub: string) => todayTile({ kind: 'tile', key: 'open-pipeline', label: 'Quotes out (not signed)', display: 'money', value: 118900, goal: null, sub }, { marginTarget: null })
    expect(card('7 quotes out, not signed')).toMatchObject({ hint: '7 quotes out, not signed', shortHint: '7 not signed' })
    expect(card('1 quote out, not signed')).toMatchObject({ shortHint: '1 not signed' })
  })
})

it('a tile for a list this person may not open is plain', () => {
  const tile = { kind: 'tile' as const, key: 'unbilled-visits', label: 'Done, not billed yet', display: 'money' as const, value: 10, goal: null }
  expect(todayTile(tile, { marginTarget: null, href: '/billing?view=ready' })!.href).toBe('/billing?view=ready')
  expect(todayTile({ ...tile, noLink: true }, { marginTarget: null, href: '/billing?view=ready' })!.href).toBeUndefined()
})
