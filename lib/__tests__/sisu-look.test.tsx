/**
 * The new look of the Sisu boards (components/sisu/look/): banner choice, the next-step line, every contest state, ties,
 * no photos, reduced motion (jest.setup.js answers "reduce"), and no ARX word, logo or color for another company.
 */
import fs from 'node:fs'
import path from 'node:path'
import { cleanup, render, screen, within } from '@testing-library/react'

import ContestBoardClient from '@/components/sisu/ContestBoardClient'
import { HARNESS_SISU_CONTESTS, HARNESS_SISU_STORE, SISU_STATES, harnessSisuState } from '@/e2e/fixtures'
import ContestsClient from '@/components/sisu/ContestsClient'
import StoreClient from '@/components/sisu/StoreClient'
import { BANNER_KEYS, bannerArtUrl, bannerFor, countdownParts, nextStep, topThree } from '@/lib/sisu-look'
import { isPublicPath } from '@/lib/public-paths'
import { SISU_DEFAULT_COLORS, contrast, lookStyle, sisuColors, sisuStyle } from '@/lib/company-look'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }), usePathname: () => '/sisu', useSearchParams: () => new URLSearchParams() }))

const root = path.join(__dirname, '../..')
const unit = { one: 'sat', many: 'sat' }
const doors = { one: 'door', many: 'doors' }
const r = (id: string, name: string, value: number, rank: number) => ({ id, name, value, rank })
type Initial = React.ComponentProps<typeof ContestBoardClient>['initial']
const draw = (state: string, opts?: Parameters<typeof harnessSisuState>[1]) => render(<ContestBoardClient contestId="c1" initial={harnessSisuState(state, opts) as unknown as Initial} />)
const text = () => document.body.textContent ?? ''

afterEach(cleanup)

describe('banner choice', () => {
  const day = ['2026-12-15T21:00:00Z', '2026-12-16T00:00:00Z'] as const
  const week = ['2026-12-07T05:00:00Z', '2026-12-14T05:00:00Z'] as const
  it('format first: rep vs rep, then anything a day or shorter', () => {
    expect(bannerFor('h2h', 'roofing', ...day)).toBe('head-to-head')
    expect(bannerFor('h2h', 'roofing', ...week)).toBe('head-to-head')
    expect(bannerFor('blitz', 'roofing', ...day)).toBe('stopwatch')
  })
  it('then the trade; a season or teams without trade art stand on the podium, the rest get the trophy', () => {
    expect(bannerFor('season', 'roofing', ...week)).toBe('roofline')
    expect(bannerFor('team', 'lawn_landscape', ...week)).toBe('lawn')
    expect(bannerFor('season', 'home_builder', ...week)).toBe('new-home')
    expect(bannerFor('blitz', 'exterior_cleaning', ...week)).toBe('exterior-cleaning')
    expect(bannerFor('season', 'service_trades', ...week)).toBe('podium')
    expect(bannerFor('team', null, ...week)).toBe('podium')
    expect(bannerFor('blitz', 'remodel', ...week)).toBe('trophy')
  })
  it('every banner has both sizes on disk, each under 120 KB, and loads without a session', () => {
    for (const key of BANNER_KEYS) for (const w of [800, 1400] as const) {
      expect(fs.statSync(path.join(root, 'public', bannerArtUrl(key, w))).size).toBeLessThan(120_000)
      expect(isPublicPath(bannerArtUrl(key, w))).toBe(true)
    }
  })
})

describe('next step', () => {
  const board = [r('a', 'Marcus Reed', 14, 1), r('b', 'Chris Park', 8, 2), r('me', 'Riley Morgan', 7, 3), r('d', 'Alex Moreno', 5, 4)]
  it('the gap to the person just above, and no place from the bottom', () => {
    expect(nextStep(board, 'me', unit)).toEqual({ lead: 'You’re 3rd.', rest: '1 more sat ties Chris for 2nd.' })
    expect(nextStep(board, 'd', unit)).toEqual({ lead: '', rest: '2 more sat tie Riley for 3rd.' })
  })
  it('leading, tied for first, and nothing at all while everyone is at 0', () => {
    expect(nextStep(board, 'a', doors)).toEqual({ lead: 'You’re 1st.', rest: '6 doors ahead of Chris.' })
    expect(nextStep([r('me', 'Riley', 4, 1), r('b', 'Chris Park', 4, 1)], 'me', doors)).toEqual({ lead: 'You’re tied for 1st with Chris.', rest: '1 more door puts you ahead.' })
    expect(nextStep([r('me', 'Riley', 0, 1), r('b', 'Chris', 0, 1)], 'me', doors)).toBeNull()
  })
  it('nobody at 0 is on the top three; the countdown drops to seconds only inside a day', () => {
    expect(topThree([r('a', 'A', 0, 1), r('b', 'B', 0, 1)])).toEqual([])
    expect(topThree(board).map((p) => p.id)).toEqual(['a', 'b', 'me'])
    expect(countdownParts(90_061_000, true).map((p) => p.label)).toEqual(['day', 'hrs', 'min'])
    expect(countdownParts(3_661_000, true).map((p) => p.n)).toEqual([1, 1, 1])
  })
})

describe('every contest state', () => {
  it.each(SISU_STATES)('%s draws without "last", "$" or a made-up winner', (state) => {
    draw(state)
    expect(text()).toContain('New Year Bash')
    expect(text()).not.toMatch(/\blast\b|\$\d/i)
  })
  it('live: countdown, the leader, your race', () => {
    draw('live')
    expect(screen.getByRole('timer')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Leader' }).textContent).toContain('Marcus R.')
    expect(screen.getByRole('status').textContent).toContain('to pass Chris')
  })
  it('everyone at 0 and not started: nobody crowned, no bars', () => {
    for (const s of ['zero', 'upcoming']) {
      draw(s)
      expect(screen.queryByRole('region', { name: 'Leader' })).toBeNull()
      expect(document.querySelector('.look-bar-fill')).toBeNull()
      cleanup()
    }
  })
  it('a tie for first shows both as leaders, each in the gold ring', () => {
    draw('tie')
    const leader = screen.getByRole('region', { name: 'Leader' })
    expect(leader.querySelectorAll('.sisu-brushed')).toHaveLength(2)
    expect(leader.textContent).toContain('Tied for 1st')
  })
  it('two people: equal sides, no podium', () => {
    draw('two')
    expect(text()).toContain('VS')
    expect(screen.queryByRole('region', { name: 'Leader' })).toBeNull()
  })
  it('a season shows its weekly heats and nothing else does', () => {
    draw('season')
    expect(screen.getByRole('region', { name: 'Weekly heats' }).textContent).toContain('Tyler')
    cleanup()
    draw('live')
    expect(screen.queryByRole('region', { name: 'Weekly heats' })).toBeNull()
  })
  it('no photos: initials, no picture of a person', () => {
    draw('nophoto')
    expect(document.querySelector('img[src*="/people/"]')).toBeNull()
    expect(document.querySelector('.sisu-face')?.textContent).toMatch(/^[A-Z]{1,2}$/)
  })
  it('ended: being checked, no crown; finished: the winner; nobody scored: no winner; cancelled: says so', () => {
    draw('ended')
    expect(text()).toContain('Results being checked')
    expect(screen.queryByRole('region', { name: 'Leader' })).toBeNull()
    cleanup()
    draw('finished')
    expect(screen.getByRole('heading', { name: 'Marcus wins' })).toBeTruthy()
    cleanup()
    draw('finished-team')
    expect(screen.getByRole('heading', { name: 'Sam’s team wins' })).toBeTruthy()
    cleanup()
    draw('nowinner')
    expect(screen.getByRole('heading', { name: 'No winner this time' })).toBeTruthy()
    cleanup()
    draw('cancelled')
    expect(text()).toContain('This contest was cancelled.')
  })
  it('reduced motion: the real numbers at once', () => {
    draw('live')
    expect(text()).toMatch(/14\s*sat/)
  })
})

describe("another company's Sisu", () => {
  it('shows no ARX word or logo on any page or state', () => {
    const pages = [
      ...SISU_STATES.map((s) => () => draw(s, { banner: 'lawn' })),
      () => render(<ContestsClient initial={HARNESS_SISU_CONTESTS as unknown as React.ComponentProps<typeof ContestsClient>['initial']} />),
      () => render(<StoreClient initial={HARNESS_SISU_STORE as unknown as React.ComponentProps<typeof StoreClient>['initial']} />),
    ]
    for (const page of pages) {
      page()
      expect(document.body.innerHTML).not.toMatch(/\barx\b|capitol/i)
      cleanup()
    }
  })
  it('the shared pieces carry no ARX word, logo or color of their own', () => {
    const sources = ['components/sisu/look/pieces.tsx', 'lib/sisu-look.ts', 'components/sisu/ContestBoardClient.tsx', 'components/sisu/ContestsClient.tsx', 'components/sisu/StoreClient.tsx']
    const css = fs.readFileSync(path.join(root, 'app/globals.css'), 'utf8')
    const all = [...sources.map((f) => fs.readFileSync(path.join(root, f), 'utf8')), css.slice(css.indexOf('/* ── Sisu boards'))].join('\n')
    // The Charcoal & Gold preset's own colors (lib/company-look.ts) never appear: color only comes through the look's variables.
    expect(all).not.toMatch(/\barx[-_ ]|\/brand\/arx|#8f8458|#a99d6c|#4a4a4a|#ddd5ad/i)
  })
})

describe('company colors on the boards', () => {
  it('nothing chosen = the neutral pair', () => {
    expect(sisuColors({ preset: 'pearl_sage' })).toEqual(SISU_DEFAULT_COLORS)
    expect(sisuColors({ preset: 'plain' })).toEqual(SISU_DEFAULT_COLORS)
  })
  it('any pick reads: white on the dark, the accent on the dark', () => {
    for (const primary of ['#24357a', '#f5e663', '#ffffff', '#000000', '#14532d']) {
      for (const accent of ['#f4bf45', '#111111', '#8899ff', '#ffffff']) {
        const { dark, accent: a } = sisuColors({ preset: 'custom', primary, accent })
        expect(contrast('#ffffff', dark)).toBeGreaterThanOrEqual(7)
        expect(contrast(a, dark)).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(sisuStyle({ preset: 'custom', primary: '#24357a', accent: '#f4bf45' })['--theme-sisu-dark']).toBe('#24357a')
    // Every other screen's style carries nothing of Sisu's.
    expect(Object.keys(lookStyle({ preset: 'navy_gold' })).filter((k) => k.includes('sisu'))).toEqual([])
  })
})
