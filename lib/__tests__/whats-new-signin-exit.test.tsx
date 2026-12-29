/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'

import WhatsNewError from '@/app/whats-new/error'
import ForgetSignInFlag from '@/components/whats-new/ForgetSignInFlag'

it('takes the one-time sign-in flag out of the address and keeps the rest', () => {
  window.history.replaceState(null, '', '/today?from=signin&open=x#top')
  render(<ForgetSignInFlag />)
  expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe('/today?open=x#top')
})

it('a What\u2019s new that will not load still leads to Today', () => {
  const reset = jest.fn()
  render(<WhatsNewError error={new Error('down')} reset={reset} />)
  expect(screen.getByRole('link', { name: 'Go to Today' }).getAttribute('href')).toBe('/today')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(reset).toHaveBeenCalled()
})
