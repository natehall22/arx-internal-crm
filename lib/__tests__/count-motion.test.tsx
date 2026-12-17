import fs from 'fs'
import path from 'path'
import { act, render } from '@testing-library/react'

import { CountTo, decimalsOf, formatCount } from '@/components/ui/count-to'
import { cardShowsMoney } from '@/lib/dashboard-cards'
import { clearMotionMemory, easeOutCubic, previousRankOrder, rankMoves, readMotionMemory, tweenValue, writeMotionMemory } from '@/lib/count-motion'

describe('count motion rules (pure)', () => {
  it('counts UP when the number rose and DOWN when it dropped, ending exactly on the value', () => {
    expect(tweenValue(10, 20, 0)).toBe(10)
    expect(tweenValue(10, 20, 0.5)).toBeGreaterThan(15) // ease out: past halfway at half time
    expect(tweenValue(10, 20, 1)).toBe(20)
    expect(tweenValue(20, 10, 0.5)).toBeLessThan(15)
    expect(tweenValue(20, 10, 0.5)).toBeGreaterThan(10)
    expect(tweenValue(20, 10, 1)).toBe(10)
    expect(easeOutCubic(-1)).toBe(0)
    expect(easeOutCubic(2)).toBe(1)
  })
  it('formats like the dashboard (money whole dollars, decimals of the final value)', () => {
    expect(formatCount('money', 1234.4)).toBe('$1,234')
    expect(formatCount('count', 12.46, 12.5)).toBe('12.5')
    expect(formatCount('count', 12.6, 13)).toBe('13')
    expect(formatCount('hours', 3.25, 3.3)).toBe('3.3 h')
    expect(formatCount('percent', 41.6, 42)).toBe('42%')
    expect(decimalsOf(3)).toBe(0)
    expect(decimalsOf(3.125)).toBe(2)
  })
  it('rank moves: who moved, from where to where (new rows do not slide)', () => {
    expect(Array.from(rankMoves(['a', 'b', 'c'], ['b', 'a', 'c', 'd']).entries())).toEqual([['b', { from: 1, to: 0 }], ['a', { from: 0, to: 1 }]])
  })
  it('previous ranks give the order a board slides from; rows new to the board and ties are handled', () => {
    expect(previousRankOrder([{ id: 'a', previous_rank: 2 }, { id: 'b', previous_rank: 1 }, { id: 'c', previous_rank: null }, { id: 'd', previous_rank: 2 }])).toEqual(['b', 'a', 'd'])
    expect(previousRankOrder([{ id: 'a', previous_rank: 1 }])).toBeNull()
    expect(previousRankOrder([{ id: 'a' }, { id: 'b', previous_rank: null }])).toBeNull()
  })
  it('memory survives a broken storage (private mode): nothing remembered, nothing thrown', () => {
    const spy = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const spy2 = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    expect(() => writeMotionMemory('k', 1)).not.toThrow()
    expect(readMotionMemory('k')).toBeNull()
    spy.mockRestore()
    spy2.mockRestore()
  })
})

describe('<CountTo>', () => {
  let frames: FrameRequestCallback[] = []
  let now = 0
  const step = (ms: number) => act(() => { now += ms; const f = frames; frames = []; f.forEach((cb) => cb(now)) })
  beforeEach(() => {
    frames = []
    now = 0
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    jest.spyOn(performance, 'now').mockImplementation(() => now)
    window.matchMedia = jest.fn().mockReturnValue({ matches: false }) as never
  })
  afterEach(() => jest.restoreAllMocks())

  it('animates from 0 on mount and ends exactly on the value', () => {
    const { container } = render(<CountTo value={100} />)
    expect(container.querySelector('[aria-hidden="true"]')?.textContent).toBe('0') // the visible number starts at 0 (the real value waits in the screen-reader text)
    step(300)
    const mid = Number(container.querySelector('[aria-hidden="true"]')?.textContent)
    expect(mid).toBeGreaterThan(0)
    expect(mid).toBeLessThan(100)
    step(600)
    expect(container.textContent).toBe('100')
  })
  it('while counting, a screen reader gets the real value, not the moving one', () => {
    const { container } = render(<CountTo value={1204} />)
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull()
    expect(container.querySelector('.sr-only')?.textContent).toBe('1,204')
    step(1000)
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull()
    expect(container.querySelector('.sr-only')).toBeNull()
  })
  it('counts every time it opens (a fresh mount starts from 0 again)', () => {
    const first = render(<CountTo value={40} />)
    step(1000)
    expect(first.container.textContent).toBe('40')
    first.unmount()
    const second = render(<CountTo value={40} />)
    expect(second.container.querySelector('[aria-hidden="true"]')?.textContent).toBe('0')
  })
  it('a percent and hours count from 0 too', () => {
    const { container } = render(<><CountTo value={42} format="percent" /><CountTo value={3.5} format="hours" /></>)
    expect(container.querySelector('[aria-hidden="true"]')?.textContent).toBe('0%')
    step(1000)
    expect(container.textContent).toBe('42%3.5 h')
  })
  it('money is drawn at its real value at once on open: no animation, no held class', () => {
    const { container } = render(<><CountTo value={5000} format="money" /><CountTo value={7} money /></>)
    expect(container.textContent).toBe('$5,0007')
    expect(frames).toHaveLength(0)
    expect(container.querySelector('.count-pre')).toBeNull()
  })
  it('a live change counts from the old value to the new one (money too)', () => {
    const { container, rerender } = render(<CountTo value={5000} format="money" />)
    rerender(<CountTo value={6000} format="money" />)
    expect(container.textContent).toBe('$5,000')
    step(300)
    const mid = Number(container.textContent?.replace(/[$,]/g, ''))
    expect(mid).toBeGreaterThan(5000)
    expect(mid).toBeLessThan(6000)
    step(1000)
    expect(container.textContent).toBe('$6,000')
    const n = render(<CountTo value={10} />)
    step(1000)
    n.rerender(<CountTo value={4} />)
    step(300)
    const down = Number(n.container.querySelector('[aria-hidden="true"]')?.textContent)
    expect(down).toBeLessThan(10)
    expect(down).toBeGreaterThan(4)
    step(1000)
    expect(n.container.textContent).toBe('4')
  })
  it('a number that arrives after the page (a dash until the fetch lands) counts from 0 once', () => {
    const { container, rerender } = render(<CountTo value={null} />)
    expect(container.textContent).toBe('—')
    rerender(<CountTo value={10} />)
    expect(container.querySelector('[aria-hidden="true"]')?.textContent).toBe('0')
    step(1000)
    expect(container.textContent).toBe('10')
  })
  it('instant (a Dollars / Sales toggle) snaps to the value', () => {
    const { container } = render(<CountTo value={6} instant />)
    expect(container.textContent).toBe('6')
    expect(frames).toHaveLength(0)
  })
  it('reduced motion: the final value at once, no frames', () => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as never
    const { container } = render(<CountTo value={70} />)
    expect(container.textContent).toBe('70')
    expect(frames).toHaveLength(0)
  })
  it('the count lasts about 700 ms', () => {
    const { container } = render(<CountTo value={100} />)
    step(650)
    expect(container.textContent).not.toBe('100')
    step(100)
    expect(container.textContent).toBe('100')
  })
  it('the hold class is removed once mounted (the number is then visible and counting)', () => {
    const { container } = render(<CountTo value={100} />)
    expect(container.querySelector('.count-pre')).toBeNull()
  })
  it('first mount: a number already visible (a slow load past the 3 s reveal) is not counted from 0', () => {
    const spy = jest.spyOn(window, 'getComputedStyle').mockReturnValue({ opacity: '1' } as never)
    const { container } = render(<CountTo value={100} />)
    spy.mockRestore()
    expect(container.textContent).toBe('100')
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull()
    expect(frames).toHaveLength(0)
  })
  it('a live change keeps the wider of the old and new text as its minimum width', () => {
    const { container, rerender } = render(<CountTo value={1000} />)
    step(1000)
    const wide = (container.querySelector('span') as HTMLElement).style.minWidth
    rerender(<CountTo value={5} />)
    expect((container.querySelector('span') as HTMLElement).style.minWidth).toBe(wide)
    step(1000)
    expect((container.querySelector('span') as HTMLElement).style.minWidth).not.toBe(wide)
  })
  it('a number that could not load is a dash, never a false 0', () => {
    const { container } = render(<CountTo value={null} />)
    expect(container.textContent).toBe('—')
  })
})

describe('the hold class has its way out (app/globals.css, app/layout.tsx)', () => {
  const root = path.join(__dirname, '../..')
  it('reduced motion, a 3 s safety reveal and a noscript rule all show the real value', () => {
    const css = fs.readFileSync(path.join(root, 'app/globals.css'), 'utf8')
    expect(css).toMatch(/\.count-pre \{ opacity: 0; animation: count-pre-reveal 0s linear 3s forwards; \}/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.count-pre \{ opacity: 1; animation: none; \} \}/)
    expect(fs.readFileSync(path.join(root, 'app/layout.tsx'), 'utf8')).toContain('<noscript><style>{\'.count-pre{opacity:1!important;animation:none!important}\'}</style></noscript>')
  })
})

describe('what is remembered', () => {
  it('sign-out also expires the deleted count-memory cookie', () => {
    document.cookie = 'capitol_motion=x; Path=/'
    clearMotionMemory()
    expect(document.cookie).not.toContain('capitol_motion=x')
  })
  it('sign-out clears every capitol.motion key (the rank order) and nothing else', () => {
    localStorage.setItem('capitol.motion.v1:u1:team-scoreboard:order', '[["a"]]')
    localStorage.setItem('other-app', 'keep')
    clearMotionMemory()
    expect(localStorage.getItem('capitol.motion.v1:u1:team-scoreboard:order')).toBeNull()
    expect(localStorage.getItem('other-app')).toBe('keep')
  })
})

describe('which cards are money (never counted on open)', () => {
  it('any card showing dollars, or owners-only / financial, is', () => {
    expect(cardShowsMoney({ kind: 'tile', key: 'x', label: 'X', display: 'money', value: 1, goal: null })).toBe(true)
    expect(cardShowsMoney({ kind: 'tile', key: 'win-rate', label: 'Win rate', display: 'percent', value: 40, goal: null })).toBe(false)
    expect(cardShowsMoney({ kind: 'tile', key: 'jobs-today', label: 'J', display: 'count', value: 3, goal: null })).toBe(false)
    expect(cardShowsMoney({ kind: 'tile', key: 'y', label: 'Y', display: 'count', value: 3, goal: null, ownersOnly: true })).toBe(true)
    expect(cardShowsMoney({ kind: 'leaderboard', key: 'z', label: 'Z', columns: [{ key: 'o', label: 'Owed', format: 'money' }], rows: [], empty: '', failed: false })).toBe(true)
    expect(cardShowsMoney({ kind: 'goal', key: 'monthly-goal', label: 'G', goalType: 'both', whose: 'mine', dollars: { value: 1, goal: 2 }, sales: { value: 1, goal: 2 } })).toBe(true)
    expect(cardShowsMoney({ kind: 'goal', key: 'monthly-goal', label: 'G', goalType: 'sales', whose: 'mine', dollars: null, sales: { value: 1, goal: 2 } })).toBe(false)
    // a catalog card with any money rule (my quotes out, unpaid by age) is money even when drawn as a list
    expect(cardShowsMoney({ kind: 'list', key: 'my-quotes-out', label: 'Q', count: 2, rows: [], empty: '', failed: false })).toBe(true)
  })
})
