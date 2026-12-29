import { expect, test } from '@playwright/test'

/** A 60-photo job grid loads the small previews, falls back to the full picture, and opens the full photo on tap. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

test('photo grid: previews in the list, full photo on tap, never a broken picture', async ({ page }) => {
  const full: string[] = []
  const photos = Array.from({ length: 60 }, (_, i) => ({
    id: `ph${i}`, filename: `photo-${i}.jpg`, photo_tag: 'final_front', created_at: '2026-12-01T15:00:00Z', work_order_id: null,
    // 0 = no preview (an older photo); 1 = a preview link that no longer loads; the rest have one.
    preview_url: i === 0 ? null : `/api/mock-preview/${i}`,
  }))
  await page.route('**/api/ops/jobs/job-grid/photos', (r) => r.fulfill({ json: { photos, portal: null, photosRequired: true } }))
  await page.route('**/api/mock-preview/*', (r) => (r.request().url().endsWith('/1') ? r.fulfill({ status: 400, body: 'expired' }) : r.fulfill({ contentType: 'image/png', body: PNG })))
  await page.route('**/api/ops/jobs/job-grid/photos/*/download', (r) => {
    full.push(r.request().url().split('/').slice(-2)[0])
    return r.fulfill({ contentType: 'image/png', body: PNG })
  })
  await page.goto('/dev-harness/phone-photo-grid')
  const imgs = page.locator('img[alt^="photo-"]')
  await expect(imgs).toHaveCount(60)
  for (const i of [0, 1, 2, 30, 59]) {
    await imgs.nth(i).scrollIntoViewIfNeeded()
    await expect.poll(() => imgs.nth(i).evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
  }
  expect(Array.from(new Set(full)).sort()).toEqual(['ph0', 'ph1'])
  await imgs.nth(30).click()
  await expect.poll(() => full.includes('ph30')).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})
