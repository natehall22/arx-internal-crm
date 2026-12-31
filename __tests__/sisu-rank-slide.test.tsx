/**
 * Sisu leaderboard rank slide: with nothing remembered the rows glide from where the server's `previous_rank` had them; what
 * this person last saw wins over it; no previous ranks = no slide.
 */
import { render } from '@testing-library/react'
import { LeaderboardSection } from '@/app/sisu/IncentivesClient'
import { MOTION_LOCAL_PREFIX } from '@/lib/count-motion'

type Row = { user_id: string; full_name: string; role: string; primary_metric: number; doors_knocked: number; rank: number; badge_count: number; previous_rank?: number | null; rank_change?: number | null }
const row = (user_id: string, rank: number, extra: Partial<Row> = {}): Row => ({ user_id, full_name: `Rep ${user_id}`, role: 'setter', primary_metric: 10 - rank, doors_knocked: 50, rank, badge_count: 0, ...extra })

const animate = jest.fn()
beforeEach(() => {
  // The test environment answers "reduced motion" (jest.setup.js); this test is about the slide, so motion is on.
  window.matchMedia = jest.fn().mockReturnValue({ matches: false }) as never
  localStorage.clear()
  animate.mockReset()
  // jsdom has no layout: every row sits 60px below the one before it.
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return Array.from(this.parentElement?.children ?? []).indexOf(this) * 60 } })
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentElement } })
  ;(HTMLElement.prototype as unknown as { animate: unknown }).animate = animate
})

// The top three stand above the list and do not slide; `board` puts them there, so the rows under test are 4th and below.
const top = [row('p1', 1), row('p2', 2), row('p3', 3)]
function board(listed: Row[]) {
  const setters = [...top, ...listed]
  return render(
      <LeaderboardSection leaderboard={{ setters, closers: [], asOf: '2026-12-16T12:00:00.000Z' }} loading={false} error={false} activeRoleTab="setters" setActiveRoleTab={() => {}} currentUserId="u1" leaderboardAsOf={new Date('2026-12-16T12:00:00.000Z')} />
  )
}
const slides = () => animate.mock.calls.map((c) => (c[0] as Array<{ transform: string }>)[0].transform)

describe('Sisu leaderboard rank slide', () => {
  it('slides each row from where previous_rank had it', () => {
    // u1 is #4 now and was #5; u2 is #5 now and was #4.
    board([row('u1', 4, { previous_rank: 5, rank_change: 1 }), row('u2', 5, { previous_rank: 4, rank_change: -1 })])
    expect(slides().sort()).toEqual(['translateY(-60px)', 'translateY(60px)'])
  })
  it('a row that was not on the board before does not slide, the others do', () => {
    board([row('u1', 4, { previous_rank: 6 }), row('u2', 5, { previous_rank: 4 }), row('u3', 6, { previous_rank: null })])
    expect(animate).toHaveBeenCalled()
    const movedDown = slides().filter((t) => t.startsWith('translateY(-'))
    expect(movedDown.length).toBeGreaterThan(0)
    expect(animate.mock.calls.length).toBeLessThan(3)
  })
  it('no previous ranks: nothing slides', () => {
    board([row('u1', 4), row('u2', 5)])
    expect(animate).not.toHaveBeenCalled()
  })
  it('what this person last saw wins over previous_rank (no repeat slide on every visit)', () => {
    localStorage.setItem(`${MOTION_LOCAL_PREFIX}u1:sisu:setters:week_default:order`, JSON.stringify([['u1', 'u2']]))
    board([row('u1', 4, { previous_rank: 5 }), row('u2', 5, { previous_rank: 4 })])
    expect(animate).not.toHaveBeenCalled()
  })
  it('reduced motion: no slide', () => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as never
    board([row('u1', 4, { previous_rank: 5 }), row('u2', 5, { previous_rank: 4 })])
    expect(animate).not.toHaveBeenCalled()
    window.matchMedia = undefined as never
  })
})
