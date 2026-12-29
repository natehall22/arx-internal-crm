/** The invoice paper (print page of a single and a master invoice): fits a phone, and prints on Letter with no cut line and no stray sheet. */
import { expect, test } from '@playwright/test'

for (const s of ['open', 'paid', 'draw', 'darklogo', 'master']) {
  test(`${s}: fits 320 to 430, taps are 44px`, async ({ page }) => {
    for (const width of [320, 375, 430]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`/dev-harness/invoice-paper?s=${s}`)
      const paper = page.getByTestId('invoice-paper')
      await expect(paper.getByTestId('invoice-headline')).toBeVisible({ timeout: 20_000 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
      for (const e of await paper.locator('dd:visible, td:visible, .inv-amount').all()) { const b = (await e.boundingBox())!; expect(b.x + b.width).toBeLessThanOrEqual(width) }
      for (const e of await paper.locator('a:visible, button:visible').all()) expect((await e.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
    }
  })
}

test('on paper: one sheet for a usual invoice, two for a long one, portrait Letter, no buttons', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium makes a PDF in a test')
  for (const [s, sheets] of [['open', 1], ['draw', 1], ['long', 2]] as const) {
    await page.goto(`/dev-harness/invoice-paper?s=${s}`)
    await expect(page.getByTestId('invoice-headline')).toBeVisible({ timeout: 20_000 })
    await page.evaluate(() => document.fonts.ready)
    const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1')
    expect([s, pdf.match(/\/Type\s*\/Page\b/g)!.length, /MediaBox \[0 0 612 792\]/.test(pdf)]).toEqual([s, sheets, true])
  }
  await page.emulateMedia({ media: 'print' })
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeHidden()
})
