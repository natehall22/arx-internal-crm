import { expect, test } from '@playwright/test'

// Sign-in at the bare product address: the company step, driven at its dev-harness address (company addresses are off here).
const PAGE = '/dev-harness/find-company'

test.describe('find your company', () => {
  for (const javaScriptEnabled of [true, false]) {
    test.describe(() => {
      test.use({ javaScriptEnabled })

      test(`fits a small phone and sends what was typed, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 568 })
        await page.goto(`${PAGE}?problem=unknown&company=acmee-lawn-and-landscape`)
        const field = page.getByLabel("Your company's web address")
        await expect(field).toHaveValue('acmee-lawn-and-landscape')
        await expect(page.getByRole('alert').filter({ hasText: 'Check the spelling' })).toBeVisible()

        await expect(field).toBeFocused()
        const button = page.getByRole('button', { name: 'Continue' })
        for (const el of [field, button]) {
          const box = (await el.boundingBox())!
          expect(box.height).toBeGreaterThanOrEqual(44)
          expect(box.x + box.width).toBeLessThanOrEqual(320)
        }
        // The fixed ending stays inside the card, beside a box wide enough to type in.
        const ending = (await page.getByText('.crmproduct.test').boundingBox())!
        expect(ending.x + ending.width).toBeLessThanOrEqual(320 - 20 - 24)
        expect((await field.boundingBox())!.width).toBeGreaterThanOrEqual(100)
        await expect(field).toHaveCSS('font-size', '16px')
        const slide = await page.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)
        expect(slide).toBeLessThanOrEqual(0)

        let sent = ''
        await page.route('**/api/auth/find-company', (route) => {
          sent = route.request().postData() ?? ''
          return route.fulfill({ contentType: 'text/html', body: '<p>Next page</p>' })
        })
        await field.fill('acme')
        await button.click()
        await expect(page.getByText('Next page')).toBeVisible()
        expect(Object.fromEntries(new URLSearchParams(sent))).toEqual({ next: '/customers', company: 'acme' })
      })
    })
  }
})
