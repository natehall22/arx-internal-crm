/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'

import CompanyMark from '@/components/CompanyMark'
import PortalShell from '@/components/portal/PortalShell'

describe('company mark (one header rule for portal, pay, selections and quotes)', () => {
  test('with a logo: the logo only, no visible name text, name kept as alt text', () => {
    const { container } = render(<CompanyMark name="Summit Roofing" logoHref="/logo.png" />)
    expect(screen.getByAltText('Summit Roofing')).toBeTruthy()
    expect(container.textContent).toBe('')
  })
  test('a logo that fails to load falls back to the name', () => {
    const { container } = render(<CompanyMark name="Summit Roofing" logoHref="/broken.png" />)
    fireEvent.error(screen.getByAltText('Summit Roofing'))
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('Summit Roofing')
  })
  test('without a logo: the name shows', () => {
    const { container } = render(<CompanyMark name="Green Lawn Co" logoHref={null} />)
    expect(container.textContent).toBe('Green Lawn Co')
    expect(container.querySelector('img')).toBeNull()
  })
  test('the portal header uses the company\'s own brand, not a literal, with and without a logo', () => {
    const base = { phone: '', email: '' }
    const a = render(<PortalShell company={{ ...base, name: 'Lakeside Builders', logoHref: '/l.png' }}><p>x</p></PortalShell>)
    expect(a.container.querySelector('header')!.textContent).toBe('')
    expect(a.getByAltText('Lakeside Builders')).toBeTruthy()
    a.unmount()
    const b = render(<PortalShell company={{ ...base, name: 'Lakeside Builders', logoHref: null }}><p>x</p></PortalShell>)
    expect(b.container.querySelector('header')!.textContent).toBe('Lakeside Builders')
    expect(b.container.textContent).not.toMatch(/ARX/)
  })
})
