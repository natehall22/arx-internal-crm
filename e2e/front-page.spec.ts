import { expect, test } from '@playwright/test'

// The new public sales page: the trade switch rewrites the samples, with and without JavaScript, and nothing runs off the side.
// It is off by default (lib/front-page.ts), so it is driven at its dev-harness address and "/" must still be today's page.
const PAGE = '/dev-harness/front-page'
const HEADLINE = { lawn: 'Every property.', roofing: 'Every inspection.' }
// every trade's words are in the page; only what is shown counts
const SHOWN = { useInnerText: true }

test('front page: the trade switch', async ({ page }) => {
  await page.goto(PAGE)
  const h1 = page.getByRole('heading', { level: 1 })
  await expect(h1).toContainText(HEADLINE.lawn, SHOWN)
  await page.getByRole('radio', { name: 'Roofing' }).check()
  await expect(h1).toContainText(HEADLINE.roofing, SHOWN)
  await expect(h1).not.toContainText(HEADLINE.lawn, SHOWN)
  await expect(page.getByRole('article', { name: 'The Whitfield job, start to finish' })).toBeVisible()
  // Keyboard: arrows move the choice.
  await page.getByRole('radio', { name: 'Roofing' }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('radio', { name: 'Home building' })).toBeChecked()
  // Further down, the slim bar says which trade shows and changes it.
  await page.locator('#pricing').scrollIntoViewIfNeeded()
  await page.getByText('Showing:').click()
  await page.getByRole('button', { name: 'Lawn and landscape' }).click()
  await expect(h1).toContainText(HEADLINE.lawn, SHOWN)
  await expect(page.getByRole('link', { name: 'Sign in' }).first()).toHaveAttribute('href', '/login')
  // the button takes the trade picked to the form
  await expect(page.getByRole('link', { name: 'Book a walkthrough' }).first()).toHaveAttribute('href', '/trial?trade=lawn')
  for (const id of ['platform', 'why', 'pricing']) await expect(page.locator(`#${id}`)).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  // A phone: the button comes before the picture, all five trades are on screen, and nothing lands on anything else.
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => window.scrollTo(0, 0))
  const box = async (css: string) => (await page.locator(css).first().boundingBox())!
  const book = await box('[data-opening] [data-book]')
  const trades = await box('[data-opening] fieldset')
  expect(book.y + book.height).toBeLessThanOrEqual(trades.y)
  expect(trades.y + trades.height).toBeLessThanOrEqual((await box('[data-opening] [data-route]')).y)
  for (const radio of await page.locator('[data-opening] fieldset label').all()) {
    const b = (await radio.boundingBox())!
    expect(b.x).toBeGreaterThanOrEqual(0)
    expect(b.x + b.width).toBeLessThanOrEqual(320)
  }
})

test.describe(() => {
  test.use({ javaScriptEnabled: false })

  test('front page: the switch works without JavaScript', async ({ page }) => {
    await page.goto(PAGE)
    await page.getByRole('radio', { name: 'Roofing' }).check()
    await expect(page.getByRole('heading', { level: 1 })).toContainText(HEADLINE.roofing, SHOWN)
    await expect(page.getByText('Tap a question').first()).toBeHidden()
  })
})

test('switched off, "/" and "/trial" are the pages they were', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('radio', { name: 'Roofing' })).toHaveCount(0)
  await page.goto('/trial')
  await expect(page.getByRole('button', { name: 'Start My Free Trial' })).toBeVisible()
})

test('the walkthrough form: the trade comes along, and a failed send says so', async ({ page }) => {
  await page.route('**/api/trial-signup', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }))
  await page.goto('/dev-harness/walkthrough?trade=cleaning')
  await expect(page.getByLabel('What do you do?')).toHaveValue('Exterior cleaning')
  for (const [label, value] of [['First name', 'Sam'], ['Last name', 'Lee'], ['Email', 'sam@example.com'], ['Phone', '555 0100'], ['Company', 'Sample Wash Co']]) {
    await page.getByLabel(label, { exact: true }).fill(value)
  }
  await page.getByRole('button', { name: 'Request my walkthrough' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'did not send' })).toBeVisible()
  // a dropped connection is not called a failure: it may have arrived
  await page.unroute('**/api/trial-signup')
  await page.route('**/api/trial-signup', (route) => route.abort('connectionreset'))
  await page.getByRole('button', { name: 'Request my walkthrough' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'couldn’t confirm' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})
