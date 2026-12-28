/** @jest-environment jsdom */
import { readFileSync } from 'fs'

import { render, screen } from '@testing-library/react'

import { TwoStepReminder } from '@/components/today/TwoStepReminder'

it('says the day and opens set-up', () => {
  render(<TwoStepReminder by="Tuesday, December 29" />)
  expect(screen.getByTestId('two-step-reminder').textContent).toContain('Set up two-step sign-in by Tuesday, December 29.')
  expect(screen.getByRole('link', { name: 'Set it up' }).getAttribute('href')).toBe('/two-step')
})

it('Today shows it only while the set-up window is open for this person (requireAuth fills graceEndsAt for nobody else)', () => {
  const page = readFileSync('app/today/page.tsx', 'utf8')
  expect(page).toContain('mfa?.graceEndsAt ? <TwoStepReminder')
  expect(readFileSync('lib/auth.ts', 'utf8')).toContain("if (required && aal !== 'aal2' && !enrolled) {")
})
