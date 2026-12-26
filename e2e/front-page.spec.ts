import { expect, test } from '@playwright/test'

// The public sales page ("/"): the trade switch rewrites the samples, with and without JavaScript, and nothing runs off the side.
const HEADLINE = { lawn: 'Every property.', roofing: 'Every inspection.' }
// every trade's words are in the page; only what is shown counts
const SHOWN = { useInnerText: true }

test('front page: the trade switch', async ({ page }) => {
  await page.goto('/')
  const h1 = page.getByRole('heading', { level: 1 })
  await expect(h1).toContainText(HEADLINE.lawn, SHOWN)
  await page.getByRole('radio', { name: 'Roofing' }).check()
  await expect(h1).toContainText(HEADLINE.roofing, SHOWN)
  await expect(h1).not.toContainText(HEADLINE.lawn, SHOWN)
  await expect(page.locator('#product').getByText('Whitfield called.')).toBeVisible()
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
  await expect(page.getByRole('link', { name: 'Book a walkthrough' }).first()).toHaveAttribute('href', '/trial')
  for (const id of ['platform', 'why', 'pricing']) await expect(page.locator(`#${id}`)).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  // The smallest phones: the opening grows, so its button never lands on top of the panel above it.
  await page.setViewportSize({ width: 320, height: 568 })
  const overlap = await page.evaluate(() => {
    const panel = Array.from(document.querySelectorAll('[data-opening] dl')).find((e) => e.getBoundingClientRect().height > 0)!
    return panel.getBoundingClientRect().bottom - document.querySelector('[data-opening] [data-book]')!.getBoundingClientRect().top
  })
  expect(overlap).toBeLessThanOrEqual(0)
})

test.describe(() => {
  test.use({ javaScriptEnabled: false })

  test('front page: the switch works without JavaScript', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('radio', { name: 'Roofing' }).check()
    await expect(page.getByRole('heading', { level: 1 })).toContainText(HEADLINE.roofing, SHOWN)
    await expect(page.getByText('Tap a question').first()).toBeHidden()
  })
})
