import { render, screen, fireEvent } from '@testing-library/react'

import { PayWeekExports } from '@/components/payroll/PayWeekExtras'

jest.mock('@/components/ui/toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }), { virtual: false })

const renderMenu = (onHelp = jest.fn()) => {
  render(
    <div>
      <button type="button">outside</button>
      <PayWeekExports periodId="p1" draft={false} provider={null} canEditCodes csvHref="#csv" onHelp={onHelp} onProviderChanged={jest.fn()} />
    </div>
  )
  const details = screen.getByText('More').closest('details') as HTMLDetailsElement
  details.setAttribute('open', '')
  return { details, onHelp }
}

describe('Pay this week: More menu closes', () => {
  it('on an outside press', () => {
    const { details } = renderMenu()
    fireEvent.pointerDown(screen.getByText('outside'))
    expect(details.hasAttribute('open')).toBe(false)
  })
  it('stays open on a press inside it', () => {
    const { details } = renderMenu()
    fireEvent.pointerDown(screen.getByText('Download raw CSV'))
    expect(details.hasAttribute('open')).toBe(true)
  })
  it('on Escape', () => {
    const { details } = renderMenu()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(details.hasAttribute('open')).toBe(false)
  })
  it('after choosing an item', () => {
    const { details, onHelp } = renderMenu()
    fireEvent.click(screen.getByText('How this is calculated'))
    expect(onHelp).toHaveBeenCalled()
    expect(details.hasAttribute('open')).toBe(false)
    details.setAttribute('open', '')
    fireEvent.click(screen.getByText('Download raw CSV'))
    expect(details.hasAttribute('open')).toBe(false)
  })
})
