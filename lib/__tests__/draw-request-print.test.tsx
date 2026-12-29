/** The print button waits for its photos; one that is still loading is asked about, never printed blank. */
import { act, fireEvent, render, screen } from '@testing-library/react'

import DrawRequestView from '@/components/funding/DrawRequest'
import { harnessDraw } from '../../e2e/funding-fixtures'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, back() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

/** Photo id → its answer; an id not here never arrives. */
let answers: Record<string, 'ok' | 'bad'>
const print = jest.fn()
beforeEach(() => {
  jest.useFakeTimers()
  print.mockClear()
  window.print = print
  window.requestAnimationFrame = ((f: FrameRequestCallback) => { setTimeout(() => f(0), 0); return 0 }) as never
  HTMLImageElement.prototype.decode = function () {
    const a = answers[this.dataset.photo!]
    return a === 'ok' ? Promise.resolve() : a === 'bad' ? Promise.reject(new Error('bad')) : new Promise(() => undefined)
  }
})
afterEach(() => jest.useRealTimers())
const open = async () => {
  render(<DrawRequestView draw={harnessDraw()} jobId="j" today="2026-12-28" company={{ name: 'Summit', address: '', phone: '', email: '', read: true }} />)
  await pass(0)
}
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })
const tap = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await pass(10) }
const printing = () => Array.from(document.querySelectorAll<HTMLElement>('img[data-prints="yes"]')).map((i) => i.dataset.photo)

it('two photos never arrive: nothing prints at the limit, and Wait asks again', async () => {
  answers = { p1: 'ok', p2: 'ok' }
  await open()
  await tap('Print or save as PDF')
  await pass(30_000)
  expect(screen.getByRole('alert').textContent).toContain('2 photos are still loading.')
  expect(print).not.toHaveBeenCalled()
  await tap('Wait')
  expect(screen.queryByRole('alert')).toBeNull()
  await pass(30_000)
  expect(screen.getByRole('alert').textContent).toContain('2 photos are still loading.')
  answers = { p1: 'ok', p2: 'ok', p3: 'ok', p4: 'ok' }
  await tap('Wait')
  expect(print).toHaveBeenCalledTimes(1)
  expect(printing()).toEqual(['p1', 'p2', 'p3', 'p4'])
})

it('leave them out: it prints without them', async () => {
  answers = { p1: 'ok', p2: 'ok' }
  await open()
  await tap('Print or save as PDF')
  await pass(30_000)
  await tap('Leave them out')
  expect(print).toHaveBeenCalledTimes(1)
  expect(printing()).toEqual(['p1', 'p2'])
})

it('all in, one bad: prints at once without the bad one; the waiver choice says it is for this printing', async () => {
  answers = { p1: 'ok', p2: 'bad', p3: 'ok', p4: 'ok' }
  await open()
  await tap('Print or save as PDF')
  expect(print).toHaveBeenCalledTimes(1)
  expect(printing()).toEqual(['p1', 'p3', 'p4'])
  expect(screen.getByText(/Your choice is for this printing only\./).className).toContain('print:hidden')
})
