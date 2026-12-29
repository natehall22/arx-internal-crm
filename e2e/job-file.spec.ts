import { expect, test, type Page } from '@playwright/test'

import { clientOrgProfile, resolveOrgProfile } from '../lib/org-profile'
import { mockJobTabs } from './job-tabs-mocks'

/**
 * The job where people open it: inside the Customer File (/dev-harness/job-tabs?embed=1 draws the file header over the job).
 * One header card, one gold next step, one place for the balance, and no action lost.
 */
async function open(page: Page, state: string, width: number, height: number, query = '') {
  await page.setViewportSize({ width, height })
  await mockJobTabs(page, state === 'cancelled' ? 'sold' : state === 'held' ? 'scheduled' : state)
  const org = resolveOrgProfile({})
  await page.route('**/api/me/effective-permissions', (r) => r.fulfill({ json: { role: 'owner', fullAccess: true, permissions: [], org: { name: 'Summit Roofing', logoHref: null, logoDarkHref: null }, flags: { profile: clientOrgProfile(org), features: { ...org.features, reminders: true } } } }))
  await page.goto(`/dev-harness/job-tabs?s=${state}&embed=1${query}`)
  await expect(header(page).getByTestId('job-money')).toContainText('$')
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

for (const width of [320, 375]) {
  test(`More never covers the job number at ${width}`, async ({ page }) => {
    for (const state of ['sold', 'build']) {
      await open(page, state, width, 740)
      const more = (await header(page).getByRole('button', { name: /^More/ }).first().boundingBox())!
      const number = (await header(page).getByText(/^Job \d/).first().boundingBox())!
      const apart = number.x + number.width <= more.x || number.y >= more.y + more.height || number.y + number.height <= more.y
      expect(apart, JSON.stringify({ more, number })).toBe(true)
      expect(number.x + number.width).toBeLessThanOrEqual(width - 16)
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

test('log call, note and task are on every tab: the header row on a computer, under the tabs on a phone', async ({ page }) => {
  await open(page, 'sold', 1440, 900, '&tab=money')
  for (const name of ['Log call', 'Add note', '+ Task']) await expect(header(page).getByRole('button', { name })).toBeVisible()
  await expect(page.getByTestId('quick-actions')).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 844 })
  for (const name of ['Log call', 'Add note', '+ Task']) await expect(page.getByTestId('quick-actions').getByRole('button', { name })).toBeVisible()
  await expect(page.getByTestId('quick-actions')).toHaveCount(1)
})

/** Counts the job's status writes; payments answer late, as they do on a real line. */
async function watch(page: Page, payments?: { status?: number; paidInFull?: boolean }) {
  const writes: string[] = []
  await page.route('**/api/ops/jobs/*', async (r) => {
    if (r.request().method() !== 'PATCH') return r.fallback()
    writes.push(r.request().postData() ?? '')
    await new Promise((done) => setTimeout(done, 800))
    await r.fulfill({ json: {} })
  })
  if (payments) {
    await page.route('**/api/ops/jobs/*/payments', async (r) => {
      await new Promise((done) => setTimeout(done, 800))
      if (payments.status) return r.fulfill({ status: payments.status, json: {} })
      await r.fulfill({ json: { payments: [], sale_amount_cents: 1632500, sale_amount_dollars: 16325, collected_cents: 1632500, collected_dollars: 16325, remaining_cents: 0, remaining_dollars: 0, payment_count: 1, paid_in_full: !!payments.paidInFull } })
    })
  }
  return writes
}

test('"Mark collected" reads the payments first and a second tap adds nothing', async ({ page }) => {
  // The page's first read says part paid; the read at the tap says paid in full.
  await open(page, 'unpaid', 1440, 900, '&next=collect')
  const writes = await watch(page, { paidInFull: true })
  const gold = header(page).getByRole('link', { name: 'Mark collected' })
  await expect(gold).toHaveAttribute('data-fix', 'paid_not_marked_collected')
  await gold.dblclick()
  await expect.poll(() => writes.length).toBe(1)
  await page.waitForTimeout(2000)
  expect(writes).toEqual([expect.stringContaining('collected')])
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('payments that cannot be read stop "Mark collected" and say so', async ({ page }) => {
  await open(page, 'unpaid', 1440, 900, '&next=collect')
  const writes = await watch(page, { status: 500 })
  await header(page).getByRole('link', { name: 'Mark collected' }).click()
  await expect(page.getByText('Could not load this job’s payments', { exact: false }).or(page.getByText("Could not load this job's payments", { exact: false }))).toBeVisible()
  expect(writes).toEqual([])
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a double tap on "Resume the job" writes once', async ({ page }) => {
  await open(page, 'held', 1440, 900)
  const writes = await watch(page)
  await header(page).getByRole('link', { name: 'Resume the job' }).dblclick()
  await expect.poll(() => writes.length).toBe(1)
  await page.waitForTimeout(1500)
  expect(writes).toHaveLength(1)
})

test('the "Fix it" spot is the gold button when it does the thing, else the job’s buttons', async ({ page }) => {
  await open(page, 'sold', 1440, 900)
  const box = header(page).locator('[data-fix~="paid_not_marked_collected"]')
  await expect(box).toHaveCount(1)
  await expect(box.getByRole('button', { name: 'Mark materials ordered' })).toBeVisible()
  await open(page, 'build', 1440, 900)
  await expect(header(page).locator('[data-fix~="crews_done_job_open"]')).toHaveRole('link')
})

test('a cancelled job says nothing is owed', async ({ page }) => {
  await open(page, 'cancelled', 1440, 900)
  await expect(header(page).getByRole('button', { name: /^Balance/ })).toContainText('Not owed')
  await expect(header(page).getByText('Unpaid', { exact: true })).toHaveCount(0)
})

test('customer papers that fail to load are said, not counted as none', async ({ page }) => {
  await mockJobTabs(page, 'scheduled')
  await page.route('**/api/customers/*/documents', (r) => r.fulfill({ status: 500, json: {} }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/dev-harness/job-tabs?s=scheduled&embed=1')
  await expect(page.getByTestId('tile-documents')).toContainText('Couldn’t load')
})

test('the balance still opens the money', async ({ page }) => {
  await open(page, 'unpaid', 1440, 900)
  await header(page).getByRole('button', { name: /^Balance/ }).click()
  await expect(page.locator('#job-tab-money')).toHaveAttribute('aria-selected', 'true')
})

for (const [w, h] of [[390, 844], [1440, 900]]) {
  test(`a file whose new version was never saved can still be replaced at ${w}`, async ({ page }) => {
    const doc = (id: string, title: string, over: object) => ({ id, title, filename: `${title}.pdf`, version: 1, status: 'active', category: 'drawings', document_role: null, is_protected: false, parent_document_id: null, created_at: '2026-10-01T12:00:00Z', updated_at: '2026-10-01T12:00:00Z', ...over })
    await open(page, 'sold', w, h)
    await page.route('**/api/ops/jobs/*/documents', (r) => r.fulfill({ json: { documents: [doc('left', 'House plans', { status: 'superseded' }), doc('new', 'Permit set', { version: 2, parent_document_id: 'was' }), doc('was', 'Permit set', { status: 'superseded' })] } }))
    await page.locator('#job-tab-files').click()
    const row = page.locator('#job-files-section').locator(w < 640 ? '[data-testid="document-row"]' : 'tbody tr').filter({ visible: true })
    await expect(row.filter({ hasText: 'House plans' }).getByText('New revision')).toBeVisible()
    await expect(row.filter({ hasText: 'Permit set' })).toHaveCount(1)
    await expect(page.locator('#job-files-section').getByText('New revision').filter({ visible: true })).toHaveCount(2)
  })
}
