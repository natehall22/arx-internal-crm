/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react'

import WhatsNewView from '@/components/WhatsNewView'
import { PRODUCT_UPDATES } from '@/lib/product-updates'

const view = (props: Partial<React.ComponentProps<typeof WhatsNewView>>) =>
  render(<WhatsNewView updates={[...PRODUCT_UPDATES]} tab="all" older={false} announcement={null} {...props} />)

it('features one card, offers older ones by address and hides drawings from screen readers', () => {
  view({})
  const cards = screen.getAllByTestId('update-card')
  expect(cards).toHaveLength(6)
  expect(cards[0].getAttribute('data-featured')).toBe('true')
  expect(screen.getByRole('link', { name: 'Show older' }).getAttribute('href')).toBe('/whats-new?older=1')
  for (const p of screen.getAllByTestId('update-picture')) expect(p.getAttribute('aria-hidden')).toBe('true')
})

it('shows the company announcement on All updates, and says plainly when a tab is empty', () => {
  view({ updates: [], announcement: { title: 'Hours', lines: ['Early close'] } })
  expect(screen.getByText('From your company')).toBeTruthy()
  expect(screen.getByText('No updates to show yet.')).toBeTruthy()
  view({ updates: [], tab: 'features' })
  expect(screen.getByText('No new features to show yet.')).toBeTruthy()
})

it('Show older names the month the older updates belong to', () => {
  view({ older: true })
  expect(screen.getAllByTestId('update-card')).toHaveLength(PRODUCT_UPDATES.length)
  expect(screen.getByRole('heading', { name: 'December 2026' })).toBeTruthy()
})

it('offers Go to Today only after sign-in, and keeps it across tabs', () => {
  view({})
  expect(screen.queryByRole('link', { name: /Go to Today/ })).toBeNull()
  view({ fromSignIn: true })
  expect(screen.getByRole('link', { name: /Go to Today/ }).getAttribute('href')).toBe('/today')
  expect(screen.getAllByRole('link', { name: 'New features' }).at(-1)!.getAttribute('href')).toBe('/whats-new?show=features&from=signin')
})
