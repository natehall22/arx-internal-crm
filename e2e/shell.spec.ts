import { expect, test } from '@playwright/test'

// Desktop layout of the app shell: fixed sidebar, content pushed right, no sideways scroll.
test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false })

test('desktop sidebar', async ({ page }, info) => {
  await page.route('http://127.0.0.1:9/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.route('**/api/me/effective-permissions', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ role: 'owner', fullAccess: true, permissions: [] }) }))
  await page.route('**/api/**', (r) => (r.request().url().includes('effective-permissions') ? r.fallback() : r.fulfill({ status: 200, contentType: 'application/json', body: '{}' })))
  await page.goto('/dev-harness/nav')
  await page.waitForSelector('text=Page content')
  const side = page.locator('aside[aria-label="Main"]')
  await expect(side).toBeVisible()
  for (const label of ['Today', 'Dashboard']) await expect(side.getByRole('link', { name: label, exact: true })).toBeVisible()
  // Menu B: named groups that drop down. This page is in none of them, so a first visit shows them closed with a count.
  for (const label of ['Sell', 'Run', 'Money']) await expect(side.getByRole('group', { name: label, exact: true })).toBeVisible()
  await expect(side.getByRole('link', { name: 'Pipeline', exact: true })).toBeHidden()
  const sell = side.getByRole('button', { name: /^Sell · \d+$/ })
  await expect(sell).toHaveAttribute('aria-expanded', 'false')
  expect((await sell.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  // Keyboard: Enter and Space toggle.
  await sell.focus()
  await page.keyboard.press('Enter')
  await expect(side.getByRole('link', { name: 'Pipeline', exact: true })).toBeVisible()
  await page.keyboard.press(' ')
  await expect(side.getByRole('link', { name: 'Pipeline', exact: true })).toBeHidden()
  await page.keyboard.press(' ')
  for (const name of [/^Run · /, /^Money · /]) await side.getByRole('button', { name }).click()
  for (const label of ['Pipeline', 'Customers', 'Reports', 'Sisu', 'Jobs', 'Schedule']) await expect(side.getByRole('link', { name: label, exact: true })).toBeVisible()
  // Remembered across a reload.
  await page.reload()
  await expect(side.getByRole('link', { name: 'Schedule', exact: true })).toBeVisible()
  // Each person picks their own theme; dark is applied to the page and remembered.
  await page.getByRole('button', { name: 'Theme' }).click()
  await page.getByRole('button', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(11, 17, 19)')
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth, pad: parseFloat(getComputedStyle(document.body).paddingLeft) }))
  expect(widths.scroll).toBeLessThanOrEqual(widths.inner)
  expect(widths.pad).toBe(240)
  await page.screenshot({ path: `e2e/screenshots/${info.project.name}-desktop-shell.png` })
})

test('pay this week on desktop', async ({ page }, info) => {
  const { PAY_WEEK } = await import('./fixtures')
  await page.route('http://127.0.0.1:9/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }))
  await page.route('**/api/admin/payroll/pay-week', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PAY_WEEK) }))
  await page.goto('/dev-harness/pay-week')
  await page.waitForSelector('text=Needs you (4)')
  await page.getByRole('button', { name: /Jordan Vale/ }).click()
  await page.getByRole('button', { name: /^Approve/ }).waitFor()
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))
  expect(widths.scroll).toBeLessThanOrEqual(widths.inner)
  await page.screenshot({ path: `e2e/screenshots/${info.project.name}-desktop-pay-week.png` })
})

test('Ask AI sits with Settings in the desktop sidebar and opens the assistant', async ({ page }) => {
  await page.route('http://127.0.0.1:9/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }))
  await page.route('**/api/me/effective-permissions', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ role: 'owner', fullAccess: true, permissions: [] }) }))
  await page.route('**/api/settings', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ profile: { aiAssistantAvailable: true }, userSettings: { ai_enabled: true } }) }))
  await page.goto('/dev-harness/nav')
  await page.waitForSelector('text=Page content')
  const ask = page.locator('aside[aria-label="Main"]').getByRole('button', { name: 'Ask AI' })
  await expect(ask).toBeVisible()
  await ask.click()
  await expect(page.getByRole('heading', { name: 'AI Assistant' })).toBeVisible()
})
