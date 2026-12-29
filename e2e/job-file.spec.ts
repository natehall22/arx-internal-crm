import { expect, test, type Page } from '@playwright/test'

import { clientOrgProfile, resolveOrgProfile } from '../lib/org-profile'
import { mockJobTabs } from './job-tabs-mocks'

/**
 * The job where people open it: inside the Customer File (/dev-harness/job-tabs?embed=1 draws the file header over the job).
 * One header card, one gold next step, one place for the balance, and no action lost.
 */
async function open(page: Page, state: string, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await mockJobTabs(page, state === 'cancelled' ? 'sold' : state)
  const org = resolveOrgProfile({})
  await page.route('**/api/me/effective-permissions', (r) => r.fulfill({ json: { role: 'owner', fullAccess: true, permissions: [], org: { name: 'Summit Roofing', logoHref: null, logoDarkHref: null }, flags: { profile: clientOrgProfile(org), features: { ...org.features, reminders: true } } } }))
  await page.goto(`/dev-harness/job-tabs?s=${state}&embed=1`)
  await expect(page.getByTestId('tile-documents')).toContainText(/\d/)
}

const header = (p: Page) => p.getByTestId('record-header')

for (const [w, h] of [[1440, 900], [1200, 675], [390, 844]]) {
  test.describe(`job in the file at ${w}x${h}`, () => {
    for (const state of ['sold', 'scheduled', 'build', 'unpaid', 'paid', 'cancelled']) {
      test(`${state}: one header card, the tabs on the first screen, nothing spills`, async ({ page }) => {
        await open(page, state, w, h)
        await expect(page.getByTestId('job-header')).toHaveCount(0)
        await expect(header(page).getByTestId('job-money')).toBeVisible()
        await expect(page.getByTestId('header-owed')).toHaveCount(0)
        // A cancelled job's notice and undo come first on the small screens.
        if (state !== 'cancelled') await expect(page.locator('#job-tab-overview')).toBeInViewport({ ratio: 1 })
        const spilled = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="job-money"] .tabular-nums')).filter((f) => {
          const box = f.closest('button')!.getBoundingClientRect()
          const r = f.getBoundingClientRect()
          return r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.right > window.innerWidth
        }).map((f) => f.textContent))
        expect(spilled).toEqual([])
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
        const gold = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="record-header"] :is(a, button)')).filter((e) => e.offsetParent !== null || getComputedStyle(e.closest('[data-testid="page-bottom-bar"]') ?? e).position === 'fixed').filter((e) => e.className.includes('look-btn-primary') && !e.className.includes('file-bar-quiet')).map((e) => e.textContent))
        expect(gold.length, gold.join(' + ')).toBeLessThanOrEqual(1)
      })
    }
  })
}

test('sold: "Order materials" is the gold one and marking them ordered is still beside it', async ({ page }) => {
  await open(page, 'sold', 1440, 900)
  await expect(header(page).getByRole('link', { name: 'Order materials' })).toHaveClass(/look-btn-primary/)
  await expect(header(page).getByRole('button', { name: 'Mark materials ordered' })).toHaveClass(/look-btn-secondary/)
})

test('the job’s menu items are in the header’s More, and each still works', async ({ page }) => {
  await open(page, 'scheduled', 1440, 900)
  await expect(page.getByTestId('job-phone-more-toggle')).toHaveCount(0)
  await header(page).getByRole('button', { name: 'More' }).click()
  for (const name of ['Edit customer', 'Pause Job', 'Cancel Job']) await expect(page.getByRole('button', { name })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel Job' }).click()
  await expect(page.getByRole('dialog', { name: /Cancel job/ })).toBeVisible()
})

test('log call, note and task sit in the header row on a computer and under what needs you on a phone', async ({ page }) => {
  await open(page, 'sold', 1440, 900)
  for (const name of ['Log call', 'Add note', '+ Task']) await expect(header(page).getByRole('button', { name })).toBeVisible()
  await expect(page.getByTestId('quick-actions')).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('#job-panel-overview').getByTestId('quick-actions')).toBeVisible()
  await expect(page.getByTestId('quick-actions')).toHaveCount(1)
})

test('the balance still opens the money', async ({ page }) => {
  await open(page, 'unpaid', 1440, 900)
  await header(page).getByRole('button', { name: /^Balance/ }).click()
  await expect(page.locator('#job-tab-money')).toHaveAttribute('aria-selected', 'true')
})
