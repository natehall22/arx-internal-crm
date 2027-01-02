/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'

import { selectNumbers } from '@/components/proposals/selectNumbers'

const box = () => {
  render(<div {...selectNumbers}><input aria-label="Qty" inputMode="decimal" defaultValue="1200" /></div>)
  return screen.getByLabelText('Qty') as HTMLInputElement
}

describe('a number box is replaced by what is typed', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('the late select never eats digits that happen to equal the old number (12000.55 over 1200 once became 0.55)', () => {
    const el = box()
    const select = jest.spyOn(el, 'select')
    fireEvent.mouseDown(el)
    el.focus()
    expect(select).toHaveBeenCalledTimes(1)
    fireEvent.input(el, { target: { value: '12' } })
    fireEvent.input(el, { target: { value: '1200' } })
    jest.runAllTimers()
    fireEvent.click(el)
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('with nothing typed, the tap still ends with the number selected', () => {
    const el = box()
    const select = jest.spyOn(el, 'select')
    fireEvent.mouseDown(el)
    el.focus()
    jest.runAllTimers()
    fireEvent.click(el)
    expect(select).toHaveBeenCalledTimes(3)
  })
})
