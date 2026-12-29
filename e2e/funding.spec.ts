import { expect, test } from '@playwright/test'

import { mockJobTabs } from './job-tabs-mocks'

/** Funding on the job's Money tab: the whole plan on a phone with no sideways scroll, 44px taps, and the bank's answer. */
for (const which of ['full', 'attention', 'empty', 'none'] as const) {
  test(`funding, ${which}: fits the phone and every button is big enough`, async ({ page }) => {
    await mockJobTabs(page, 'build', which)
    await page.goto('/dev-harness/job-tabs?s=build&tab=money')
    const card = page.getByTestId('funding-card')
    await expect(card).toBeVisible({ timeout: 20_000 })
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(wide).toBeLessThanOrEqual(0)
    for (const b of await card.getByRole('button').all()) {
      if (!(await b.isVisible())) continue
      expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
    }
    // No figure is cut off.
    for (const f of await card.locator('dd').all()) expect(await f.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
  })
}

test('the bank approves less: the sheet says what will be billed and who pays the rest', async ({ page }) => {
  await mockJobTabs(page, 'build')
  await page.goto('/dev-harness/job-tabs?s=build&tab=money')
  await page.getByTestId('funding-card').getByRole('button', { name: 'Bank’s answer' }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Approved', { exact: true }).fill('80000')
  await expect(sheet.getByTestId('funding-will-bill')).toHaveText('Makes an invoice for $72,000.')
  await expect(sheet.getByText('The other $15,000 becomes its own line')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Make the invoice' })).toBeInViewport()
})

test('a bank draw names the bank and is emailed to the bank, not the client', async ({ page }) => {
  await mockJobTabs(page, 'build')
  await page.goto('/dev-harness/job-tabs?s=build&tab=money')
  await expect(page.getByText('Billed to First Community Bank')).toHaveCount(1, { timeout: 20_000 })
  await page.getByRole('button', { name: 'Email invoice' }).click()
  await expect(page.getByRole('textbox').and(page.locator('[type=email]'))).toHaveValue('draws@firstcommunity.test')
  await expect(page.getByText('First Community Bank gets this invoice by email now. The client does not see it.')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
})

test('the draw request fits a phone, and what is missing and every button stay off the paper', async ({ page }) => {
  await page.goto('/dev-harness/draw-request')
  await expect(page.getByTestId('draw-missing')).toContainText('Rough electrical failed and has not passed yet.', { timeout: 20_000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  for (const b of await page.getByTestId('draw-request').getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  await page.getByRole('button', { name: 'Leave out' }).first().click()
  await expect(page.getByText('3 of 4 print.')).toBeVisible()
  await page.emulateMedia({ media: 'print' })
  await expect(page.getByTestId('draw-missing')).toBeHidden()
  await expect(page.getByTestId('draw-request').getByRole('button')).toHaveCount(0)
  await expect(page.getByText('Drywall hung, great room')).toBeHidden()
  await expect(page.getByText('Upstairs hall')).toBeVisible()
  await expect(page.getByText('Please pay')).toBeVisible()
})

test('a roofing job has no Funding', async ({ page }) => {
  await mockJobTabs(page, 'scheduled')
  await page.goto('/dev-harness/job-tabs?s=scheduled&tab=money')
  await expect(page.locator('#payments-section')).toBeVisible()
  await expect(page.locator('#funding-section')).toHaveCount(0)
  await expect(page.getByTestId('job-jump').getByRole('button', { name: 'Funding' })).toHaveCount(0)
})
