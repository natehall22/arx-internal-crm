import { fireEvent, render, screen } from '@testing-library/react'

import ContactLine from '@/components/customer-file/ContactLine'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/lib/customer-file/events', () => ({ logFileEvent: jest.fn() }))

describe('ContactLine', () => {
  it('shows selectable tel/mailto links and a separate edit pencil for editors', () => {
    render(<ContactLine customerId="c1" phone="7045550142" email="a@example.com" canEdit />)
    const phone = screen.getByRole('link', { name: '(704) 555-0142' })
    expect(phone).toHaveAttribute('href', 'tel:+17045550142')
    expect(phone).toHaveAttribute('draggable', 'false')
    expect(screen.getByRole('link', { name: 'a@example.com' })).toHaveAttribute('href', 'mailto:a@example.com')
    fireEvent.click(screen.getByRole('button', { name: 'Edit phone' }))
    expect(screen.getByLabelText('Phone')).toBeInTheDocument()
  })

  it('gives read-only viewers the links but no pencil', () => {
    render(<ContactLine customerId="c1" phone="7045550142" email="a@example.com" canEdit={false} />)
    expect(screen.getByRole('link', { name: '(704) 555-0142' })).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('lets editors add a missing value through the pencil', () => {
    render(<ContactLine customerId="c1" phone={null} email={null} canEdit />)
    fireEvent.click(screen.getByRole('button', { name: 'Add email' }))
    expect(screen.getByLabelText('Email')).toBeInTheDocument()
  })

  it('treats a placeholder email as empty and returns focus to the opener after Cancel', () => {
    render(<ContactLine customerId="c1" phone="7045550142" email="noemail@noemail.com" canEdit />)
    expect(screen.queryByRole('link', { name: /noemail/ })).toBeNull()
    const add = screen.getByRole('button', { name: 'Add email' })
    fireEvent.click(add)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Add email' })).toHaveFocus()
  })

  it('keeps focus on the pencil after closing the editor', () => {
    render(<ContactLine customerId="c1" phone="7045550142" email={null} canEdit />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit phone' }))
    fireEvent.keyDown(screen.getByLabelText('Phone'), { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Edit phone' })).toHaveFocus()
  })
})
