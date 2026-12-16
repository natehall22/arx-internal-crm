/** @jest-environment node */
import { renderToStaticMarkup } from 'react-dom/server'

import { CountTo, MotionMemoryProvider } from '@/components/ui/count-to'
import { motionKey } from '@/lib/count-motion'

describe('server HTML: the starting value the browser counts from, never a false 0', () => {
  it('a remembered non-money value starts at the remembered value (no flash)', () => {
    expect(renderToStaticMarkup(<MotionMemoryProvider userId="u1" initial={{ [motionKey('k')]: 10 }}><CountTo value={70} memoryKey="k" /></MotionMemoryProvider>)).toBe('10')
  })
  it('nothing remembered: the REAL value', () => {
    expect(renderToStaticMarkup(<CountTo value={70} />)).toBe('70')
    expect(renderToStaticMarkup(<MotionMemoryProvider userId="u1" initial={{}}><CountTo value={70} memoryKey="k" /></MotionMemoryProvider>)).toBe('70')
  })
  it('money renders its real value in the HTML, even with a key and a stray stored value', () => {
    expect(renderToStaticMarkup(<MotionMemoryProvider userId="u1" initial={{ [motionKey('m')]: 4000 }}><CountTo value={5000} format="money" memoryKey="m" /></MotionMemoryProvider>)).toBe('$5,000')
    expect(renderToStaticMarkup(<CountTo value={5000} format="money" />)).toBe('$5,000')
  })
  it('a number that could not load is a dash', () => {
    expect(renderToStaticMarkup(<CountTo value={null} />)).toBe('—')
  })
})
