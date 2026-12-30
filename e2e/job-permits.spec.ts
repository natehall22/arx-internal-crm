import { expect, test, type Page } from '@playwright/test'

import type { JobPermit, PermitInspection } from '../lib/job-permits'
import { mockJobTabs } from './job-tabs-mocks'

/** The permit list on the job page: long names, no sideways scroll at 320 to 1440, 44px taps, and a failed permit inspection given a new date. */
const insp = (id: string, type: string, date: string, result: PermitInspection['result'], over: Partial<PermitInspection> = {}): PermitInspection => ({ id, type, date, result, note: null, fee: null, stageId: null, reinspectionOf: null, inCosts: false, costAmount: null, createdAt: `2026-12-0${id}T12:00:00Z`, ...over })
const permit = (over: Partial<JobPermit>): JobPermit => ({ id: 'p1', type: 'Building', number: 'BP-2026-1234', status: 'approved', pulledBy: null, fee: null, appliedOn: null, issuedOn: null, expiresOn: null, note: null, removed: false, files: [], inCosts: false, costAmount: null, inspections: [], ...over })
const MANY: JobPermit[] = [
  permit({ pulledBy: 'Us', fee: 1850, appliedOn: '2026-08-10', issuedOn: '2026-08-28', expiresOn: '2027-08-28', files: [{ id: 'f1', name: 'Stamped plans and permit card', replaced: false }], inspections: [insp('1', 'Footing', '2026-09-08', 'passed'), insp('2', 'Framing', '2026-11-02', 'passed')] }),
  permit({ id: 'p2', type: 'Electrical', number: 'EL-2026-000184726-RES', pulledBy: 'Brightline Electric of Greater Cabarrus County', fee: 210, inspections: [insp('3', 'Rough-in', '2026-12-20', 'failed', { note: 'Boxes over the island are not nailed off. Inspector wants to see the panel schedule.', fee: 75, stageId: 'c' })] }),
  permit({ id: 'p3', type: 'Septic / well', number: null, status: 'pending' }),
  permit({ id: 'p4', type: 'Driveway', number: 'DW-88', expiresOn: '2027-01-14' }),
]

const STAGES = [{ id: 'c', key: 'rough', name: 'Mechanical rough-in', date: '2026-12-15', dependsOn: [], done: false }, { id: 'd', key: 'drywall', name: 'Drywall', date: '2027-01-06', dependsOn: ['rough'], done: false }]

async function open(page: Page, state: 'build' | 'scheduled', permits: JobPermit[]) {
  await mockJobTabs(page, state)
  const saved: unknown[] = []
  await page.route('**/api/ops/jobs/*/permits**', (r) => {
    if (r.request().method() !== 'GET') {
      saved.push(r.request().postDataJSON())
      return r.fulfill({ json: { ok: true, permitId: 'p1', inspectionId: 'i9' } })
    }
    return r.fulfill({ json: { ready: true, permits, canEdit: true, canSeeMoney: true, canAddCost: true, todayYmd: '2026-12-28', stages: state === 'build' ? STAGES : [] } })
  })
  await page.goto(`/dev-harness/job-tabs?s=${state}&tab=crews`)
  await expect(page.locator('#job-permit')).toBeVisible()
  return saved
}
/** Badges and arrows cut off inside the card (the page itself does not scroll sideways then). */
const outside = (page: Page) => page.locator('#job-permit').evaluate((card) => Array.from(card.querySelectorAll('li button *')).filter((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > card.getBoundingClientRect().right).map((e) => e.textContent))
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const smallTaps = (page: Page, root: string) =>
  page.locator(`${root} :is(button, a, input, select):visible`).evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => `${e.tagName} ${e.textContent || e.getAttribute('type')}: ${e.getBoundingClientRect().height}`))

for (const width of [320, 390, 1440]) {
  test(`a builder's permits at ${width}px: names never cut, problems first, details on tap`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const saved = await open(page, 'build', MANY)
    const list = page.getByTestId('permit-list')
    await expect(list.getByRole('listitem')).toHaveCount(4)
    await expect(list.getByRole('listitem').nth(0)).toContainText('Inspection failed')
    await expect(list.getByRole('listitem').nth(1)).toContainText('Expires Jan 14')
    // One line per permit on a computer; on a phone the badge may drop under the name, and the name is never cut.
    if (width > 640) expect(await list.getByRole('listitem').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)).filter((h) => h > 50))).toEqual([])
    else expect(await list.locator('li button > span > span:first-child').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent))).toEqual([])
    expect(await sideways(page)).toBeLessThanOrEqual(0)
    expect(await smallTaps(page, '#job-permit')).toEqual([])
    expect(await outside(page)).toEqual([])
    await list.getByRole('button', { name: /Electrical/ }).click()
    const panel = page.getByTestId('side-panel')
    await expect(panel).toBeVisible()
    // The page makes room for the panel on a computer: the rows get narrow, the badges stay inside.
    await page.waitForTimeout(400)
    expect(await outside(page)).toEqual([])
    await panel.getByRole('button', { name: 'Set re-inspection date' }).click()
    await expect(panel).toContainText('Drywall is set for Jan 6.')
    await expect(panel).toContainText('To fix: Brightline Electric')
    await expect(panel.getByRole('button', { name: 'Passed' })).toHaveCount(0)
    // Nothing cut off inside the panel (text for screen readers is one pixel wide on purpose).
    const cut = await panel.evaluate((el) => [el, ...Array.from(el.querySelectorAll('*'))].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 1 && (getComputedStyle(e).overflowX !== 'visible' || e.tagName === 'BUTTON') && !['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName)).map((e) => `${e.tagName}.${e.className} ${e.scrollWidth}>${e.clientWidth}`))
    expect(cut).toEqual([])
    expect(await smallTaps(page, '[data-testid="side-panel"]')).toEqual([])
    await panel.getByLabel('Day').fill('2027-01-04')
    await panel.getByRole('button', { name: 'Set re-inspection date' }).click()
    await expect.poll(() => saved.length).toBe(1)
    expect(saved[0]).toMatchObject({ permitId: 'p2', reinspection_of: '3', inspection_date: '2027-01-04' })
  })
}

test('a roofing job with one permit keeps its line; "Add another permit" is under More', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, 'scheduled', [permit({})])
  await expect(page.locator('#job-permit')).toContainText('Permit approved · #BP-2026-1234')
  await expect(page.getByTestId('permit-list')).toHaveCount(0)
  await page.locator('#job-permit').getByRole('button', { name: 'More for permits' }).click()
  await page.getByRole('button', { name: 'Add another permit' }).click()
  await expect(page.getByTestId('side-panel')).toContainText('Add a permit')
  expect(await sideways(page)).toBeLessThanOrEqual(0)
})

test('the Overview says a permit inspection failed and opens the permits', async ({ page }) => {
  await open(page, 'build', MANY)
  await page.locator('#job-tab-overview').click()
  await page.getByRole('button', { name: /rough-in permit inspection failed/ }).click()
  await expect(page.locator('#job-permit')).toBeInViewport()
})
