import { expect, test, type Page } from '@playwright/test'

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

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
/** The job's photo route: p3 fails, the rest answer, p1 slowly. */
const photos = (page: Page) => page.route('**/api/ops/jobs/*/photos/*/download', async (r) => {
  if (r.request().url().includes('/p3/')) return r.fulfill({ status: 404, json: { error: 'Photo not found' } })
  if (r.request().url().includes('/p1/')) await new Promise((done) => setTimeout(done, 1500))
  return r.fulfill({ contentType: 'image/png', body: PIXEL })
})

for (const [width, big] of [[320, ''], [320, '?big=1'], [390, '?big=1']] as const) {
  test(`the draw request at ${width} wide${big ? ', seven digits' : ''}: no sideways scroll, no figure cut, 44px taps`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await photos(page)
    await page.goto(`/dev-harness/draw-request${big}`)
    await expect(page.getByTestId('draw-rows')).toContainText('Draw 4 Drywall (this one)', { timeout: 20_000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
    for (const f of await page.getByTestId('draw-request').locator('dd').all()) { const b = await f.boundingBox(); if (b) expect(b.x + b.width).toBeLessThanOrEqual(width) }
    for (const b of await page.getByTestId('draw-request').getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  })
}

test('the paper: what is missing, the buttons, a photo left out and one that will not open stay off it; it prints once the photos are in', async ({ page, browserName }) => {
  await photos(page)
  await page.addInitScript(() => { (window as any).printed = []; window.print = () => { (window as any).printed.push(Array.from(document.querySelectorAll<HTMLImageElement>('img[data-prints="yes"]')).every((i) => i.complete && i.naturalWidth > 0)) } })
  await page.goto('/dev-harness/draw-request', { waitUntil: 'domcontentloaded' })
  const box = page.getByTestId('draw-missing')
  await expect(box).toContainText('Rough electrical failed and has not passed yet.', { timeout: 20_000 })
  await expect(box).toContainText('Lien waiver Queen City Plumbing.pdf: check that it is signed.')
  await expect(box).toContainText('1 photo could not be opened and will not print.', { timeout: 20_000 })
  await page.getByRole('button', { name: 'Print or save as PDF' }).click()
  await expect.poll(() => page.evaluate(() => (window as any).printed)).toEqual([true])
  await page.getByText('Dec 16, 2026').locator('..').getByRole('button', { name: 'Leave out' }).click()
  await expect(page.getByText('2 of 4 print.')).toBeVisible()
  await page.emulateMedia({ media: 'print' })
  await expect(box).toBeHidden()
  await expect(page.getByTestId('draw-request').getByRole('button')).toHaveCount(0)
  await expect(page.getByText('Lien waiver Queen City Plumbing.pdf, Dec 15, 2026')).toBeHidden()
  await expect(page.getByText('Upstairs hall')).toBeHidden()
  await expect(page.getByText('Drywall hung, great room')).toBeVisible()
  await expect(page.getByRole('table')).toBeVisible()
  await expect(page.getByText('Figures as of Dec 28, 2026.')).toBeVisible()
  await expect(page.getByText('Lien waiver: Piedmont Framing, signed by Marcus Hale, Nov 12, 2026')).toBeVisible()
  // Portrait Letter, and no blank sheet at the end.
  if (browserName !== 'chromium') return // only Chromium makes a PDF in a test
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1')
  expect([pdf.match(/\/Type\s*\/Page\b/g)!.length, /MediaBox \[0 0 612 792\]/.test(pdf)]).toEqual([2, true])
})

test('a roofing job has no Funding', async ({ page }) => {
  await mockJobTabs(page, 'scheduled')
  await page.goto('/dev-harness/job-tabs?s=scheduled&tab=money')
  await expect(page.locator('#payments-section')).toBeVisible()
  await expect(page.locator('#funding-section')).toHaveCount(0)
  await expect(page.getByTestId('job-jump').getByRole('button', { name: 'Funding' })).toHaveCount(0)
})
