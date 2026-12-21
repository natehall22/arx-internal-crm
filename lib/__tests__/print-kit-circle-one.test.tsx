/** @jest-environment jsdom */
import { render } from '@testing-library/react'
import AppointmentCardsClient from '@/app/admin/print-kit/appointment-cards/AppointmentCardsClient'
import { appointmentKinds, printKitAvailable, printKitBrand } from '@/lib/print-kit'

jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => <nav /> }))

const roof = { id: 'roofing', label: 'Roofing', terms: { inspection: 'Inspection' } } as never
const lawn = { id: 'lawn', label: 'Lawn', terms: { inspection: 'Estimate' } } as never
const brand = printKitBrand(roof, { name: 'x', logoHref: null, original: true })

describe('print kit gate', () => {
  it('only the original roofing company has a kit; unknown original = empty', () => {
    expect(printKitAvailable(roof, true)).toBe(true)
    expect(printKitAvailable(roof, false)).toBe(false)
    expect(printKitAvailable(roof, undefined)).toBe(false)
    expect(printKitAvailable(lawn, true)).toBe(false)
  })
})

describe('appointment card circle-one row', () => {
  it('offers Free inspection only when soft wash is not set up', () => {
    expect(appointmentKinds(brand, false)).toEqual(['Free Inspection'])
    const { container } = render(<AppointmentCardsClient brand={brand} />)
    expect(container.querySelectorAll('.kind-row').length).toBe(4)
    expect(container.textContent).not.toMatch(/soft wash/i)
    expect(container.textContent).not.toContain('Circle one')
  })
  it('adds Soft wash beside it when set up, on all four cards', () => {
    const { container } = render(<AppointmentCardsClient brand={brand} softWash />)
    const rows = Array.from(container.querySelectorAll('.kind-row'))
    expect(rows).toHaveLength(4)
    for (const r of rows) expect(Array.from(r.children).map((c) => c.textContent)).toEqual(['Free Inspection', 'Soft wash'])
    expect(container.textContent).toContain('Circle one')
    expect(container.textContent).toContain('Circle appointment day')
  })
})
