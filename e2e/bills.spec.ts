import { expect, test } from '@playwright/test'

import { mockJobTabs } from './job-tabs-mocks'

/** Vendor bills on the job's Money tab (home builders): fits a phone, 44px taps, and nothing of it on a roofing job. */
test('bills: no sideways scroll, no figure cut off, every button big enough', async ({ page }) => {
  await mockJobTabs(page, 'build')
  await page.goto('/dev-harness/job-tabs?s=build&tab=money')
  const card = page.getByTestId('bills-card')
  await expect(card.getByTestId('bill-row')).toHaveCount(4)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  for (const b of await card.getByRole('button', { name: 'Record payment' }).all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  for (const f of await page.locator('[data-testid=bills-card] dd, [data-testid=house-totals] dd').all()) expect(await f.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
})

test('Record payment opens filled in, with its button reachable', async ({ page }) => {
  await mockJobTabs(page, 'build')
  await page.goto('/dev-harness/job-tabs?s=build&tab=money')
  await page.getByTestId('bill-row').nth(1).getByRole('button', { name: 'Record payment' }).click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByLabel('Amount')).toHaveValue('8640.00')
  await sheet.getByRole('button', { name: 'Record payment' }).scrollIntoViewIfNeeded()
  await expect(sheet.getByRole('button', { name: 'Record payment' })).toBeInViewport()
})

test('a roofing job has no Bills', async ({ page }) => {
  await mockJobTabs(page, 'scheduled')
  await page.goto('/dev-harness/job-tabs?s=scheduled&tab=money')
  await expect(page.locator('#payments-section')).toBeVisible()
  await expect(page.locator('#job-bills')).toHaveCount(0)
  await expect(page.getByTestId('job-jump').getByRole('button', { name: 'Bills' })).toHaveCount(0)
})

test('a roofer with trade bills on: Bills on the Money tab, no budget, nothing cut off', async ({ page }) => {
  await mockJobTabs(page, 'scheduled', 'none', true)
  await page.goto('/dev-harness/job-tabs?s=scheduled&tab=money&bills=1')
  await expect(page.getByTestId('bill-row')).toHaveCount(4)
  await expect(page.getByTestId('budget-card')).toHaveCount(0)
  await expect(page.getByTestId('job-jump').getByRole('button', { name: 'Budget' })).toHaveCount(0)
  await page.getByTestId('job-jump').getByRole('button', { name: 'Bills' }).click()
  await expect(page.getByTestId('bills-card').getByRole('heading', { name: 'Bills' })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
})
