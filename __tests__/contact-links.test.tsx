import { render, screen } from '@testing-library/react'

import EmailLink from '@/components/EmailLink'
import PhoneLink from '@/components/PhoneLink'
import { isPlaceholderEmail, mailtoHref } from '@/lib/format'
import { normalizeIdentityEmail } from '@/lib/customers'

describe('PhoneLink / EmailLink: drag-selectable on desktop, still tap-to-call / tap-to-mail', () => {
  it('PhoneLink renders a non-draggable, selectable tel: anchor with the formatted number', () => {
    render(<PhoneLink value="7049038092" />)
    const a = screen.getByRole('link', { name: '(704) 903-8092' })
    expect(a).toHaveAttribute('href', 'tel:+17049038092')
    expect(a).toHaveAttribute('draggable', 'false')
    expect(a.className).toContain('select-text')
  })

  it('PhoneLink keeps a caller className and still adds select-text', () => {
    render(<PhoneLink value="704-903-8092" className="font-bold" />)
    const a = screen.getByRole('link')
    expect(a.className).toContain('font-bold')
    expect(a.className).toContain('select-text')
  })

  it('PhoneLink prints plain text (no link) for blank or undialable values', () => {
    const { container, rerender } = render(<PhoneLink value={null} empty="No phone" />)
    expect(container).toHaveTextContent('No phone')
    rerender(<PhoneLink value="ext 12" />)
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('EmailLink renders a non-draggable, selectable mailto: anchor', () => {
    render(<EmailLink value=" pat@example.com " />)
    const a = screen.getByRole('link', { name: 'pat@example.com' })
    expect(a).toHaveAttribute('href', 'mailto:pat@example.com')
    expect(a).toHaveAttribute('draggable', 'false')
    expect(a.className).toContain('select-text')
  })

  it('EmailLink prints plain text for a bad address and the placeholder for blank', () => {
    const { container, rerender } = render(<EmailLink value="not-an-email" />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(container).toHaveTextContent('not-an-email')
    rerender(<EmailLink value={null} />)
    expect(container).toHaveTextContent('—')
  })

  it('mailtoHref rejects the none@none.com placeholder', () => {
    expect(mailtoHref('none@none.com')).toBeNull()
    expect(mailtoHref('a@b.co')).toBe('mailto:a@b.co')
  })

  it.each(['none@none.com', 'noemail@noemail.com', 'NoEmail@example.com'])('placeholder %s is one rule for links and identity matching', (e) => {
    expect(isPlaceholderEmail(e)).toBe(true)
    expect(mailtoHref(e)).toBeNull()
    expect(normalizeIdentityEmail(e)).toBeNull()
  })
})
