import { act, render, screen, fireEvent } from '@testing-library/react'

import { PayWeekExports } from '@/components/payroll/PayWeekExtras'

jest.mock('@/components/ui/toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }), { virtual: false })

beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})

/** Pay this week's less-used actions are the kit's MoreMenu (a bottom sheet on a phone, never a list off the screen's edge). */
describe('Pay this week: More menu', () => {
  it('lists the four actions, closes on an outside press, and runs the one chosen', () => {
    jest.useFakeTimers()
    const onHelp = jest.fn()
    render(
      <div>
        <button type="button">outside</button>
        <PayWeekExports periodId="p1" draft={false} provider={null} canEditCodes csvHref="#csv" onHelp={onHelp} onProviderChanged={jest.fn()} />
      </div>
    )
    const more = screen.getByRole('button', { name: 'More' })
    fireEvent.click(more)
    expect(screen.getByRole('link', { name: 'Download raw CSV' }).getAttribute('href')).toBe('#csv')
    expect(screen.getByRole('button', { name: 'Choose payroll company' })).toBeTruthy()
    fireEvent.pointerDown(screen.getByText('outside'))
    expect(screen.queryByText('Download raw CSV')).toBeNull()
    fireEvent.click(more)
    fireEvent.click(screen.getByRole('button', { name: 'How this is calculated' }))
    act(() => { jest.runAllTimers() })
    expect(onHelp).toHaveBeenCalled()
    expect(screen.queryByText('Download raw CSV')).toBeNull()
    jest.useRealTimers()
  })
})
