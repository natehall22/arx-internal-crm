import { act, render } from '@testing-library/react'

import { CountTo, MotionMemoryProvider, decimalsOf, formatCount } from '@/components/ui/count-to'
import { cardShowsMoney } from '@/lib/dashboard-cards'
import { MOTION_COOKIE, MOTION_COOKIE_MAX_BYTES, clearMotionMemory, easeOutCubic, motionKey, motionFor, parseMotionCookie, previousRankOrder, rankMoves, readMotionMemory, serializeMotionCookie, tweenValue, withRemembered, writeMotionMemory } from '@/lib/count-motion'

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
  const mem = (full: Record<string, number>) => Object.fromEntries(Object.entries(full).map(([k, v]) => [motionKey(k), v]))
  const withMemory = (ui: React.ReactElement, initial: Record<string, number> = {}) => render(<MotionMemoryProvider userId="u1" initial={mem(initial)}>{ui}</MotionMemoryProvider>)
  const cookieMemory = () => parseMotionCookie(document.cookie.split('; ').find((c) => c.startsWith(`${MOTION_COOKIE}=`))?.slice(MOTION_COOKIE.length + 1))
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
    document.cookie = `${MOTION_COOKIE}=; Max-Age=0; Path=/`
    localStorage.clear()
    frames = []
    now = 0
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    jest.spyOn(performance, 'now').mockImplementation(() => now)
    window.matchMedia = jest.fn().mockReturnValue({ matches: false }) as never
  })
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })
  const flushWrites = () => act(() => { jest.runOnlyPendingTimers() })

  it('nothing remembered yet: the real value from the first paint (never a false 0), then remembered (short key, one write)', () => {
    const { container } = withMemory(<><CountTo value={100} memoryKey="dash:won" /><CountTo value={7} memoryKey="dash:sent" /></>)
    expect(container.textContent).toBe('1007')
    expect(frames).toHaveLength(0)
    const spy = jest.spyOn(document, 'cookie', 'set')
    flushWrites()
    expect(spy).toHaveBeenCalledTimes(1) // both values in ONE cookie write
    spy.mockRestore()
    expect(cookieMemory()).toEqual({ u: 'u1', v: { [motionKey('dash:won')]: 100, [motionKey('dash:sent')]: 7 } })
  })
  it('counts DOWN from the last value seen when the number dropped', () => {
    const { container } = withMemory(<CountTo value={40} memoryKey="dash:won" />, { 'dash:won': 100 })
    expect(container.textContent).toBe('100')
    step(450)
    const mid = Number(container.textContent)
    expect(mid).toBeLessThan(100)
    expect(mid).toBeGreaterThan(40)
    step(600)
    expect(container.textContent).toBe('40')
  })
  it('counts UP from the last value when it rose, and between later changes from what is shown', () => {
    const { container, rerender } = withMemory(<CountTo value={20} memoryKey="k" />, { k: 10 })
    expect(container.textContent).toBe('10')
    step(1000)
    expect(container.textContent).toBe('20')
    rerender(<MotionMemoryProvider userId="u1" initial={mem({ k: 10 })}><CountTo value={5} memoryKey="k" /></MotionMemoryProvider>)
    expect(container.textContent).toBe('20')
    step(1000)
    expect(container.textContent).toBe('5')
  })
  it('a number that arrives after the page (a dash until the fetch lands) counts from what this person last saw, then from the latest look', () => {
    const { container, rerender } = withMemory(<CountTo value={null} memoryKey="ops:sold" />, { 'ops:sold': 4 })
    expect(container.textContent).toBe('—')
    const ui = (v: number | null) => <MotionMemoryProvider userId="u1" initial={mem({ 'ops:sold': 4 })}><CountTo value={v} memoryKey="ops:sold" /></MotionMemoryProvider>
    rerender(ui(10))
    step(450)
    expect(Number(container.textContent)).toBeGreaterThan(4)
    expect(Number(container.textContent)).toBeLessThan(10)
    step(600)
    expect(container.textContent).toBe('10')
    flushWrites()
    rerender(ui(null)) // the period changes: a dash while it loads
    expect(container.textContent).toBe('—')
    rerender(ui(30))
    step(450)
    expect(Number(container.textContent)).toBeGreaterThan(10) // from the last look (10), not from the page-load value (4)
    step(600)
    expect(container.textContent).toBe('30')
  })
  it('a number that arrives late with nothing remembered shows its real value (no count from a false 0)', () => {
    const { container, rerender } = withMemory(<CountTo value={null} memoryKey="ops:new" />)
    rerender(<MotionMemoryProvider userId="u1" initial={{}}><CountTo value={10} memoryKey="ops:new" /></MotionMemoryProvider>)
    expect(container.textContent).toBe('10')
    expect(frames).toHaveLength(0)
  })
  it('money: its real value at once, never remembered; a live change counts from the old value', () => {
    const { container, rerender } = withMemory(<CountTo value={5000} format="money" memoryKey="dash:sold" />, { 'dash:sold': 4000 })
    expect(container.textContent).toBe('$5,000')
    flushWrites()
    expect(cookieMemory()).toBeNull()
    rerender(<MotionMemoryProvider userId="u1" initial={{}}><CountTo value={6000} format="money" memoryKey="dash:sold" /></MotionMemoryProvider>)
    expect(container.textContent).toBe('$5,000')
    step(1000)
    expect(container.textContent).toBe('$6,000')
  })
  it('instant (a Dollars / Sales toggle) snaps to the value: no count across modes', () => {
    const { container } = withMemory(<CountTo value={6} instant memoryKey="k" />, { k: 1 })
    expect(container.textContent).toBe('6')
    expect(frames).toHaveLength(0)
  })
  it('reduced motion: the final value at once, no frames', () => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as never
    const { container } = withMemory(<CountTo value={70} memoryKey="k" />, { k: 10 })
    expect(container.textContent).toBe('70')
    expect(frames).toHaveLength(0)
  })
  it('a number that could not load is a dash, never a false 0', () => {
    const { container } = render(<CountTo value={null} />)
    expect(container.textContent).toBe('—')
  })
})

describe('memory store', () => {
  it('another person’s cookie on a shared browser counts as nothing; junk is ignored', () => {
    const raw = serializeMotionCookie('u1', { a: 3, b: 4 })
    expect(motionFor(parseMotionCookie(raw), 'u1')).toEqual({ a: 3, b: 4 })
    expect(motionFor(parseMotionCookie(raw), 'u2')).toEqual({})
    expect(parseMotionCookie('%7Bnot json')).toBeNull()
    expect(parseMotionCookie(encodeURIComponent(JSON.stringify({ u: 'u1', v: { a: 'x', b: 2 } })))).toEqual({ u: 'u1', v: { b: 2 } })
  })
  it('stays under the BYTE cap with realistic crew-uuid row keys, dropping the oldest', () => {
    const user = '6f1c2a9e-1b7d-4c3e-9a51-2d8f0e4b7c61'
    let m: Record<string, number> = {}
    for (let i = 0; i < 400; i++) {
      const crew = `${(0x10000000 + i).toString(16)}-4b2a-4c9d-8e7f-${(0x100000000000 + i * 7919).toString(16)}`
      m = withRemembered(m, { [motionKey(`dash:crews:${crew}:hours`)]: 1234.56 + i }, user)
      expect(serializeMotionCookie(user, m).length).toBeLessThanOrEqual(MOTION_COOKIE_MAX_BYTES)
    }
    expect(MOTION_COOKIE_MAX_BYTES).toBeLessThanOrEqual(2048)
    const crew399 = `${(0x10000000 + 399).toString(16)}-4b2a-4c9d-8e7f-${(0x100000000000 + 399 * 7919).toString(16)}`
    expect(m[motionKey(`dash:crews:${crew399}:hours`)]).toBe(1633.56) // newest kept
    expect(Object.keys(m).length).toBeGreaterThan(50) // short keys: many metrics fit
  })
  it('short keys are stable and small', () => {
    expect(motionKey('dash:crews:6f1c2a9e-1b7d-4c3e-9a51-2d8f0e4b7c61:hours')).toBe(motionKey('dash:crews:6f1c2a9e-1b7d-4c3e-9a51-2d8f0e4b7c61:hours'))
    expect(motionKey('dash:a').length).toBeLessThanOrEqual(8)
    expect(motionKey('dash:a')).not.toBe(motionKey('dash:b'))
  })
  it('sign-out clears every capitol.motion key and the cookie', () => {
    localStorage.setItem('capitol.motion.v1:u1:team-scoreboard:order', '[["a"]]')
    localStorage.setItem('other-app', 'keep')
    document.cookie = `${MOTION_COOKIE}=${serializeMotionCookie('u1', { a: 1 })}; Path=/`
    clearMotionMemory()
    expect(localStorage.getItem('capitol.motion.v1:u1:team-scoreboard:order')).toBeNull()
    expect(localStorage.getItem('other-app')).toBe('keep')
    expect(document.cookie).not.toContain(`${MOTION_COOKIE}=%7B`)
  })
})

describe('which cards may be remembered', () => {
  it('any card showing dollars, or owners-only / financial, never is', () => {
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
