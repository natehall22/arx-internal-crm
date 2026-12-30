import { expect, test, type Page } from '@playwright/test'

import { renderRequestPage, type RequestView } from '../lib/request-page'
import { CONNECT_OFF, CONNECT_ON, REQUEST_LAWN, REQUEST_LONG } from './request-page-fixtures'
import { PHONE_API } from './phone-fixtures'

/** The customer's request page (one plain page, drawn here by the same function the address serves) and the owner's screen for it. */
const SHOTS = process.env.REQUEST_SHOTS
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${test.info().project.name}.png`, fullPage: true }) }

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
}

const VIEWS: Array<[string, RequestView]> = [
  ['form', { kind: 'form', values: { from: 'google' } }],
  ['problem', { kind: 'form', values: { name: 'Dana Whitfield', message: 'Two beds in front.' }, problem: { field: 'phone', text: 'Please enter a phone number or an email, so we can reach you.' } }],
  ['thanks', { kind: 'thanks' }],
  ['off', { kind: 'closed' }],
]

test('request page: works with JavaScript off, fits every width, every box and button big enough', async ({ browser, page: sized }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: sized.viewportSize()! })
  const page = await context.newPage()
  for (const [who, company] of [['lawn', REQUEST_LAWN], ['long', REQUEST_LONG]] as const) {
    for (const [name, view] of VIEWS) {
      for (const width of [sized.viewportSize()!.width, 320]) {
        await page.setViewportSize({ width, height: 700 })
        await page.setContent(renderRequestPage(company, view))
        const wide = await page.locator('main *').evaluateAll((els) => els.filter((el) => !el.closest('.trap') && el.getBoundingClientRect().right > window.innerWidth + 0.5).length).catch(() => 0)
        expect(wide, `${who} ${name} ${width}`).toBe(0)
        for (const el of await page.locator('main input:not([type=hidden]):not(#hp_check), main select, main textarea, main button, main a').all()) {
          const box = (await el.boundingBox())!
          expect(box.height, `${who} ${name}`).toBeGreaterThanOrEqual(44)
          expect(box.x + box.width).toBeLessThanOrEqual(width)
        }
      }
      if (who === 'lawn') {
        await page.setViewportSize(sized.viewportSize()!)
        await shot(page, `customer-${name}`)
      }
    }
  }
  await context.close()
})

test('request page: every box has its label and iPhones do not zoom in', async ({ page }) => {
  await page.setContent(renderRequestPage(REQUEST_LAWN, VIEWS[0][1]))
  for (const label of ['Your name', 'Phone', 'Email', 'Address', 'What do you need?', 'Message']) {
    const box = page.getByLabel(label, { exact: true })
    await expect(box).toBeVisible()
    expect(await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16)
  }
  await expect(page.locator('script')).toHaveCount(0)
})

async function openScreen(page: Page, connect: unknown, answer: unknown = { ok: true }) {
  const sent: unknown[] = []
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/lead-sources/connect') {
      if (route.request().method() === 'POST') { sent.push(route.request().postDataJSON()); return route.fulfill({ json: answer }) }
      return route.fulfill({ json: connect })
    }
    return PHONE_API[path] ? route.fulfill({ json: PHONE_API[path] }) : route.fulfill({ json: {} })
  })
  await page.goto('/dev-harness/phone-campaigns?tab=website')
  await page.waitForSelector('text=Your request page')
  return sent
}

test('Connect your website: what is wrong first, the people, the links; a test says what it checked', async ({ page }) => {
  const sent = await openScreen(page, CONNECT_ON, { ok: true, test: { saved: true, removed: true, email: 'sent', goesTo: { name: 'Olive Owner', turns: 0 }, addressOpens: true } })
  await expect(page.getByText('Leads are being turned away')).toBeVisible()
  await expect(page.getByText('Turning leads away since Nov 7 (12 tries)').first()).toBeVisible()
  await expect(page.getByText('Dana Whitfield')).toBeVisible()
  await fits(page)
  const main = page.locator('.look-card')
  for (const el of await main.locator('button, a, input, textarea, summary').all()) {
    if (!(await el.isVisible())) continue
    const box = (await el.boundingBox())!
    expect(box.height, await el.innerText().catch(() => '')).toBeGreaterThanOrEqual(43.5)
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  }
  await page.getByRole('button', { name: 'Send a test to Zapier' }).click()
  await expect(page.getByText('It works', { exact: true })).toBeVisible()
  await expect(page.getByText('This can’t see the form on your own website.')).toBeVisible()
  await fits(page)
  await shot(page, 'owner-on')
  await page.getByRole('button', { name: 'Add as a lead' }).first().click()
  await expect.poll(() => sent).toEqual([{ action: 'test', id: 'd2' }, { action: 'add', id: 'p1' }])
})

test('Connect your website: off is one tap from on', async ({ page }) => {
  const sent = await openScreen(page, CONNECT_OFF)
  await shot(page, 'owner-off')
  await fits(page)
  await page.getByRole('button', { name: 'Turn on my request page' }).click()
  await expect.poll(() => sent).toEqual([{ action: 'page', on: true }])
})
