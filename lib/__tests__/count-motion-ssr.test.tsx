/** @jest-environment node */
import { renderToStaticMarkup } from 'react-dom/server'

import { CountTo, MotionMemoryProvider } from '@/components/ui/count-to'

describe('no flash: the server draws the same starting value the browser counts from', () => {
  it('the remembered value for this person, else 0; money always 0', () => {
    expect(renderToStaticMarkup(<MotionMemoryProvider userId="u1" initial={{ k: 10 }}><CountTo value={70} memoryKey="k" /></MotionMemoryProvider>)).toBe('10')
    expect(renderToStaticMarkup(<CountTo value={70} />)).toBe('0')
    expect(renderToStaticMarkup(<MotionMemoryProvider userId="u1" initial={{ m: 4000 }}><CountTo value={5000} format="money" memoryKey="m" /></MotionMemoryProvider>)).toBe('$0')
    expect(renderToStaticMarkup(<CountTo value={null} />)).toBe('—')
  })
})
