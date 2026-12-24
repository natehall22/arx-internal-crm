import { expect, test } from '@playwright/test'

/**
 * "Fix it" links (lib/needs-fix.ts): open a job with ?fix=, the spot is highlighted and focused below the header, it stays
 * until the rule passes, and clears after the save that fixes it. A fix already made says "Already done". The harness renders
 * the real job page; /api is mocked, with the fix check answering from whether the permit has been saved.
 */
async function mock(page: import('@playwright/test').Page, state: { fixed: boolean; status?: number }) {
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }))
  await page.route('**/api/needs-you/fix**', (route) => route.fulfill({ status: state.status ?? 200, contentType: 'application/json', body: JSON.stringify({ open: state.fixed ? [] : ['permit_pending'], checked: ['permit_pending', 'no_install_date'] }) }))
  await page.route('**/api/ops/jobs/*/permit', (route) => {
    if (route.request().method() !== 'PATCH') return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
    state.fixed = true
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
  })
}

test('the spot is highlighted, stays while broken, and clears once fixed', async ({ page }) => {
  await mock(page, { fixed: false })
  await page.goto('/dev-harness/job-page?fix=permit_pending')
  const spot = page.locator('[data-fix~="permit_pending"]')
  await expect(spot).toHaveAttribute('data-fix-on', 'open')
  await expect(spot).toHaveAttribute('data-fix-label', 'Needs permit approval')
  await expect(spot).toBeInViewport()
  await expect(spot).toBeFocused()
  // A tap on the spot (not a fix) leaves the highlight on.
  await spot.getByRole('heading', { name: 'Permit' }).click()
  await page.waitForTimeout(800)
  await expect(spot).toHaveAttribute('data-fix-on', 'open')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/highlight-${test.info().project.name}.png` })
  await spot.getByRole('button', { name: 'No permit needed' }).click()
  await expect(page.getByTestId('fix-note')).toHaveText('Fixed')
  await expect(spot).not.toHaveAttribute('data-fix-on', /.*/, { timeout: 10_000 })
})

test('a slow fix check: the page is already at the spot, and rings only once the answer is in', async ({ page }) => {
  await mock(page, { fixed: false })
  let answer = () => {}
  const held = new Promise<void>((resolve) => { answer = resolve })
  await page.route('**/api/needs-you/fix**', async (route) => {
    await held
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ open: ['permit_pending'], checked: ['permit_pending'] }) })
  })
  await page.goto('/dev-harness/job-page?fix=permit_pending')
  const spot = page.locator('[data-fix~="permit_pending"]')
  await expect(spot).toBeInViewport()
  await expect(page.locator('[data-fix-on]')).toHaveCount(0)
  answer()
  await expect(spot).toHaveAttribute('data-fix-on', 'open')
  await expect(spot).toBeFocused()
})

test('already fixed by someone else: says so, no highlight', async ({ page }) => {
  await mock(page, { fixed: true })
  await page.goto('/dev-harness/job-page?fix=permit_pending')
  await expect(page.getByTestId('fix-note')).toHaveText('Already done')
  await expect(page.locator('[data-fix-on]')).toHaveCount(0)
})

test('no access, or a made-up key: the page just opens', async ({ page }) => {
  await mock(page, { fixed: false, status: 403 })
  await page.goto('/dev-harness/job-page?fix=permit_pending')
  await expect(page.getByText('26-0042').first()).toBeVisible()
  await page.goto('/dev-harness/job-page?fix=%3Cscript%3E')
  await expect(page.getByText('26-0042').first()).toBeVisible()
  await expect(page.locator('[data-fix-on]')).toHaveCount(0)
  await expect(page.getByTestId('fix-note')).toHaveCount(0)
})

test('a page opened from Today says so and goes back there', async ({ page }) => {
  await mock(page, { fixed: false })
  await page.route('**/api/dashboard/**', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }))
  // Today is a harness screen here: stamp the history entry the way an in-app tap from /today would.
  await page.addInitScript(() => { if (!window.history.state?.__arxPrev) window.history.replaceState({ __arxPrev: '/today' }, '') })
  await page.goto('/dev-harness/today-owner')
  await page.goto('/dev-harness/job-page?fix=permit_pending')
  const back = page.getByTestId('back-link').first()
  await expect(back).toHaveText(/← Today/)
  await expect(page.getByTestId('back-link')).toHaveCount(1)
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  if (process.env.SHOT_DIR) {
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(3500)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: `${process.env.SHOT_DIR}/back-to-today-${test.info().project.name}.png` })
  }
})

/** A Needs you row's spot (lib/needs-target.ts): the one ring from the app layout, on any page that names the element. */
test('a Today row rings its exact record and clears when the list drops it', async ({ page }) => {
  const state = { listed: true }
  await page.route('**/api/**', (route) => route.fulfill({ status: route.request().method() === 'GET' ? 404 : 200, contentType: 'application/json', body: '{}' }))
  await page.goto('/dev-harness/checkups')
  const id = ((await page.locator('[data-fix^="checkup:"]').first().getAttribute('data-fix')) ?? '').slice('checkup:'.length)
  expect(id).not.toBe('')
  await page.route('**/api/needs-you/fix**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ open: state.listed ? [`checkup:${id}`] : [], checked: [`checkup:${id}`] }) }))
  await page.goto(`/dev-harness/checkups?fix=row&row=checkups-due:${id}&at=checkup:${id}`)
  const spot = page.locator(`[data-fix~="checkup:${id}"]`)
  await expect(spot).toHaveAttribute('data-fix-on', 'open')
  await expect(spot).toHaveAttribute('data-fix-label', 'Checkup due')
  await expect(spot).toBeFocused()
  await expect(page.locator('[data-fix-on]')).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  state.listed = false
  await page.evaluate(() => fetch('/api/checkups', { method: 'POST' }))
  await expect(page.getByTestId('fix-note')).toHaveText('Fixed')
  await expect(spot).not.toHaveAttribute('data-fix-on', /.*/, { timeout: 10_000 })
})
