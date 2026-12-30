/** @jest-environment jsdom */
// Every badge Sisu shows opens one box: what it takes, and for an earned one whose it is, when, and the manager's note.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import IncentivesClient, { RepProfileModal, badgeCriteriaHint, sisuWords } from '@/app/sisu/IncentivesClient'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'
import { HARNESS_INCENTIVES, HARNESS_MY_BADGES, HARNESS_PROFILE_BADGES } from '@/e2e/fixtures'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/sisu',
  useSearchParams: () => new URLSearchParams(),
}))
jest.mock('@/hooks/useOrgFeatures', () => ({
  useOrgProfile: (p: unknown) => p ?? null,
  useOrgFeatures: () => ({ canvassing: true, payroll: true }),
  useOrgTimeZone: () => 'America/New_York',
}))

const lawn = clientOrgProfile(resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 7 } }))
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
const box = () => clean(screen.getAllByRole('dialog').at(-1)!.textContent ?? '')
const open = async (name: string) => {
  const b = screen.getByRole('button', { name: `About the ${name} badge` })
  b.focus()
  fireEvent.click(b)
  await flush()
  return b
}
const escape = async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); await flush() }

beforeEach(() => {
  global.fetch = jest.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('/api/sisu/badges') ? { badges: HARNESS_PROFILE_BADGES } : {}) })) as never
})
afterEach(cleanup)

describe('what a badge takes, in words', () => {
  const b = (criteria_type: string, criteria_value: number | null, over: Record<string, unknown> = {}) => ({ criteria_type, criteria_value, description: null, earned: false, ...over }) as never
  it('says the rule as a sentence: what to do, or what was done', () => {
    expect(badgeCriteriaHint(b('doors_knocked_milestone', 200))).toBe('Knock 200 doors in one week')
    expect(badgeCriteriaHint(b('doors_knocked_milestone', 200, { earned: true }))).toBe('Knocked 200 doors in one week')
    expect(badgeCriteriaHint(b('closed_sales_milestone', 1))).toBe('Close 1 sale in one month')
    expect(badgeCriteriaHint(b('closed_sales_milestone', 5, { earned: true }))).toBe('Closed 5 sales in one month')
    expect(badgeCriteriaHint(b('first_closed_sale', null, { earned: true }))).toBe('Closed a first sale')
    expect(badgeCriteriaHint(b('first_inspection_set', null), sisuWords(lawn))).toBe('Set your first estimate visit')
  })
  it('a rule nothing counts by itself says a manager gives it', () => {
    expect(badgeCriteriaHint(b('inspections_set_milestone', 10), sisuWords(lawn))).toBe('Set 10 estimate visits in one week. A manager gives this one.')
    expect(badgeCriteriaHint(b('streak_weekly_sales', 3))).toBe('Hit the weekly sales goal 3 weeks in a row. A manager gives this one.')
    expect(badgeCriteriaHint(b('close_rate_threshold', 40))).toBe('Reach a 40% close rate. A manager gives this one.')
    for (const t of ['spiff_winner', 'top_leaderboard', 'doors_knocked_milestone']) expect(badgeCriteriaHint(b(t, null))).toBe('Given by a manager')
  })
  it('the badge\'s own description wins, unless blank', () => {
    expect(badgeCriteriaHint(b('doors_knocked_milestone', 200, { description: 'Door machine.' }))).toBe('Door machine.')
    // The ten types, with and without a description: whatever nothing counts says a manager gives it.
    const counted = ['first_inspection_set', 'first_closed_sale', 'doors_knocked_milestone', 'closed_sales_milestone']
    const byHand = ['inspections_set_milestone', 'streak_weekly_inspections', 'streak_weekly_sales', 'close_rate_threshold', 'spiff_winner', 'top_leaderboard']
    for (const t of counted) for (const description of [null, 'Our words']) expect(badgeCriteriaHint(b(t, 10, { description }))).not.toMatch(/manager/i)
    for (const t of byHand) {
      expect(badgeCriteriaHint(b(t, 10))).toMatch(/manager/i)
      expect(badgeCriteriaHint(b(t, 10, { description: 'Set 10 inspections in a week.' }))).toBe('Set 10 inspections in a week. A manager gives this one.')
    }
    // A counted rule with no number is never counted either.
    expect(badgeCriteriaHint(b('closed_sales_milestone', null, { description: 'Big month' }))).toBe('Big month. A manager gives this one.')
    expect(badgeCriteriaHint(b('doors_knocked_milestone', 200, { description: '   ' }))).toBe('Knock 200 doors in one week')
  })
  it('a badge a manager handed out never claims the count was reached', () => {
    expect(badgeCriteriaHint(b('doors_knocked_milestone', 200, { earned: true, by_hand: true }))).toBe('Knock 200 doors in one week')
  })
})

describe('My Sisu', () => {
  const draw = () => render(<IncentivesClient {...({ ...HARNESS_INCENTIVES, activeSpiffs: [], earnedBadges: HARNESS_MY_BADGES } as unknown as React.ComponentProps<typeof IncentivesClient>)} />)

  it('an earned badge: rule, mine, the company day, the note; Escape returns to the badge', async () => {
    draw(); await flush()
    const trigger = await open('First sale')
    expect(box()).toContain('Closed a first sale')
    expect(box()).toContain('Earned by you on Nov 30, 2026') // 02:30 UTC on Dec 1 is still Nov 30 in New York
    expect(box()).not.toContain('Note')
    await escape()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('a hand-given one shows the note and says who gives it', async () => {
    draw(); await flush()
    await open('Front porch favorite')
    expect(box()).toContain('Given by a manager')
    expect(box()).toContain('Note: Three neighbors called about you.')
  })

  it('not earned yet: what it takes and how far along I am', async () => {
    draw(); await flush()
    await open('Door machine')
    expect(box()).toContain('Knock 300 doors in one week')
    expect(box()).toContain('Not earned yet')
    expect(box()).toContain('You: 212 of 300 doors')
    expect(box()).not.toContain('Earned by')
  })
})

describe('a colleague\'s badges from the leaderboard', () => {
  const entry = { user_id: 'u9', full_name: 'Jordan Vale', role: 'setter', primary_metric: 4, doors_knocked: 120, rank: 1, badge_count: 2 }
  it('shows whose and when, never progress, and Escape closes only the badge box', async () => {
    const onClose = jest.fn()
    render(<RepProfileModal entry={entry as never} onClose={onClose} />)
    await flush()
    await open('Door machine')
    expect(box()).toContain('Knocked 300 doors in one week')
    expect(box()).toContain('Earned by Jordan Vale on Dec 14, 2026')
    expect(box()).not.toContain('You:')
    await escape()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
  })
})
