import { expect, test, type Locator, type Page } from '@playwright/test'

import { mockJobTabs } from './job-tabs-mocks'

/**
 * The job page's standard: a purchase order, an invoice, the signed contract, the crew assignment and job cost are each on
 * screen at most TWO taps after opening the job, with no scrolling by the person, on a desktop and on a 390px phone.
 */
const SIZES = [{ name: 'desktop', width: 1363, height: 936 }, { name: 'phone-390', width: 390, height: 844 }]

const tab = (p: Page, key: string) => p.locator(`#job-tab-${key}`)

const WANTED: Array<{ name: string; taps: Array<(p: Page) => Locator>; there: (p: Page) => Locator }> = [
  { name: 'purchase order', taps: [(p) => tab(p, 'materials')], there: (p) => p.getByText('ABC Supply · PO 26-0037-1').first() },
  { name: 'invoice', taps: [(p) => tab(p, 'money'), (p) => p.getByTestId('job-jump').getByRole('button', { name: 'Invoices' })], there: (p) => p.getByText('INV-1001').first() },
  { name: 'signed contract', taps: [(p) => tab(p, 'files')], there: (p) => p.getByTestId('job-related').getByRole('link', { name: /agreement/i }) },
  { name: 'crew assignment', taps: [(p) => tab(p, 'crews')], there: (p) => p.locator('#job-trades').getByText('Sparky Roofing LLC').first() },
  { name: 'job cost', taps: [(p) => tab(p, 'money'), (p) => p.getByTestId('job-jump').getByRole('button', { name: 'Job costs' })], there: (p) => p.locator('#job-costs-ledger') },
]

async function open(page: Page, query = '') {
  await mockJobTabs(page, 'scheduled')
  await page.goto(`/dev-harness/job-tabs?s=scheduled${query}`)
  await expect(page.getByTestId('tile-purchaseOrders')).toContainText('waiting on delivery')
}

for (const size of SIZES) {
  test.describe(`job page, ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })

    for (const w of WANTED) {
      test(`${w.name} within two taps`, async ({ page }) => {
        await open(page)
        // The first tap is on screen as the page opens.
        await expect(w.taps[0](page)).toBeInViewport()
        expect(w.taps.length).toBeLessThanOrEqual(2)
        for (const t of w.taps) {
          await expect(t(page)).toBeInViewport()
          await t(page).click()
        }
        await expect(w.there(page)).toBeInViewport()
      })
    }

    test('all six tabs show without scrolling sideways, and the tab is in the address for Back and refresh', async ({ page }) => {
      await open(page)
      await expect(page.getByRole('tablist', { name: 'Job sections' }).getByRole('tab')).toHaveCount(6)
      for (const t of await page.getByRole('tablist', { name: 'Job sections' }).getByRole('tab').all()) await expect(t).toBeInViewport({ ratio: 1 })
      await tab(page, 'money').click()
      await expect(page).toHaveURL(/tab=money/)
      await page.reload()
      await expect(tab(page, 'money')).toHaveAttribute('aria-selected', 'true')
      await tab(page, 'files').click()
      await page.goBack()
      await expect(tab(page, 'money')).toHaveAttribute('aria-selected', 'true')
    })

    test('an old anchor link opens its tab at that place', async ({ page }) => {
      await mockJobTabs(page, 'scheduled')
      await page.goto('/dev-harness/job-tabs?s=scheduled#payments-section')
      await expect(tab(page, 'money')).toHaveAttribute('aria-selected', 'true')
      await expect(page.locator('#payments-section')).toBeInViewport()
    })

    test('a person with no job-money access sees no money strip, tile or jump to it', async ({ page }) => {
      await open(page, '&money=0')
      await expect(page.getByTestId('job-money')).toHaveCount(0)
      await expect(page.getByTestId('tile-invoices')).toHaveCount(0)
      await tab(page, 'money').click()
      await expect(page.getByTestId('job-jump').getByRole('button', { name: 'Invoices' })).toHaveCount(0)
    })
  })
}

/** Each money figure against its OWN box: a figure can spill out of its tile without the page scrolling sideways. */
for (const width of [320, 375, 390, 640, 768, 1024, 1280]) {
  test(`seven-digit money stays inside its own box at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await mockJobTabs(page, 'build', 'full', false, true)
    await page.goto('/dev-harness/job-tabs?s=build&big=1')
    await expect(page.getByTestId('job-money')).toContainText('$1,450,000.00')
    await expect(page.getByTestId('tile-costs')).toContainText('$1,450,000')
    const spilled = await page.evaluate(() => {
      const figures = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="job-money"] .tabular-nums, [data-testid="tile-figure"]'))
      return figures.flatMap((f) => {
        const box = f.closest('button')!.getBoundingClientRect()
        const r = f.getBoundingClientRect()
        return r.left < box.left - 0.5 || r.right > box.right + 0.5 ? [`${f.textContent}: ${Math.round(r.right - box.right)}px`] : []
      })
    })
    expect(spilled).toEqual([])
  })
}

test('the file header’s Mark done with the job on screen opens the balance window and stays put', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockJobTabs(page, 'scheduled')
  await page.goto('/dev-harness/job-tabs?s=scheduled&embed=1&next=complete')
  await expect(page.getByTestId('tile-purchaseOrders')).toContainText('waiting on delivery')
  await page.getByRole('link', { name: 'Mark done' }).click()
  const confirm = page.getByRole('button', { name: 'Mark complete', exact: true })
  await confirm.click()
  await expect(page.getByRole('button', { name: 'Complete Anyway' })).toBeVisible()
  await expect(page).toHaveURL(/dev-harness/)
})

test('a Next link to the same page switches the tab, again after another tab was chosen', async ({ page }) => {
  await mockJobTabs(page, 'scheduled')
  await page.goto('/dev-harness/job-tabs?s=scheduled&follow=1')
  await expect(page.getByTestId('tile-purchaseOrders')).toContainText('waiting on delivery')
  const link = page.getByRole('link', { name: 'Harness link to materials' })
  for (const away of ['money', 'overview']) {
    await link.click()
    await expect(tab(page, 'materials')).toHaveAttribute('aria-selected', 'true')
    await tab(page, away).click()
    await expect(tab(page, away)).toHaveAttribute('aria-selected', 'true')
  }
  await link.click()
  await expect(tab(page, 'materials')).toHaveAttribute('aria-selected', 'true')
})
