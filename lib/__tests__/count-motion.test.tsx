import { act, render } from '@testing-library/react'

import { CountTo, decimalsOf, formatCount } from '@/components/ui/count-to'
import { countStart, easeOutCubic, rankMoves, readMotionMemory, tweenValue, writeMotionMemory } from '@/lib/count-motion'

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
  it('starts from the remembered value, else 0', () => {
    expect(countStart(42)).toBe(42)
    expect(countStart(null)).toBe(0)
    expect(countStart(NaN)).toBe(0)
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
    localStorage.clear()
    frames = []
    now = 0
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    jest.spyOn(performance, 'now').mockImplementation(() => now)
    window.matchMedia = jest.fn().mockReturnValue({ matches: false }) as never
  })
  afterEach(() => jest.restoreAllMocks())

  it('first visit counts up from 0, then remembers the value for this person and metric', () => {
    const { container } = render(<CountTo value={100} memoryKey="u1:dash:sold" />)
    expect(container.textContent).toBe('0')
    step(450)
    const mid = Number(container.textContent)
    expect(mid).toBeGreaterThan(50)
    expect(mid).toBeLessThan(100)
    step(600)
    expect(container.textContent).toBe('100')
    expect(readMotionMemory('u1:dash:sold')).toBe(100)
  })
  it('next visit counts DOWN from the last value seen when the number dropped', () => {
    writeMotionMemory('u1:dash:sold', 100)
    const { container } = render(<CountTo value={40} memoryKey="u1:dash:sold" />)
    expect(container.textContent).toBe('100')
    step(450)
    const mid = Number(container.textContent)
    expect(mid).toBeLessThan(100)
    expect(mid).toBeGreaterThan(40)
    step(600)
    expect(container.textContent).toBe('40')
  })
  it('counts UP from the last value when it rose, and between later changes from what is shown', () => {
    writeMotionMemory('k', 10)
    const { container, rerender } = render(<CountTo value={20} memoryKey="k" />)
    expect(container.textContent).toBe('10')
    step(1000)
    expect(container.textContent).toBe('20')
    rerender(<CountTo value={5} memoryKey="k" />)
    expect(container.textContent).toBe('20')
    step(1000)
    expect(container.textContent).toBe('5')
  })
  it('reduced motion: the final value at once, no frames', () => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as never
    writeMotionMemory('k', 10)
    const { container } = render(<CountTo value={70} memoryKey="k" format="money" />)
    expect(container.textContent).toBe('$70')
    expect(frames).toHaveLength(0)
  })
  it('a number that could not load is a dash, never a false 0', () => {
    const { container } = render(<CountTo value={null} />)
    expect(container.textContent).toBe('—')
  })
})
