import { expect, test, type Locator, type Page } from '@playwright/test'

import { mockSupplierBills } from './supplier-bills-fixtures'

/** The Supplier bills page: fits every phone (320 too), 44px taps, one bill typed in once with every question it can ask. */
const PDF = { name: 'Tryon 88213.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 bill') }
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
const bigEnough = async (at: Locator) => {
  for (const b of await at.locator('button:visible, a:visible, input:visible, select:visible').all()) {
    const box = (await b.boundingBox())!
    const type = await b.getAttribute('type')
    if (type !== 'radio') expect(box.height, await b.innerText().catch(() => '')).toBeGreaterThanOrEqual(43.5)
    if (await b.evaluate((e) => /INPUT|SELECT/.test(e.tagName) && (e as HTMLInputElement).type !== 'radio')) expect(parseFloat(await b.evaluate((e) => getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16)
  }
}
/** Nothing inside the box is cut off or sticks out of it. */
const inside = async (box: Locator) => {
  const b = (await box.boundingBox())!
  for (const e of await box.locator('span:visible, strong:visible, dd:visible, p:visible').all()) {
    const r = await e.boundingBox()
    if (r && r.width > 0) expect(r.x + r.width, await e.innerText()).toBeLessThanOrEqual(b.x + b.width + 0.5)
  }
}
const open = async (page: Page, screen = 'supplier-bills') => { await page.goto(`/dev-harness/${screen}`); await expect(page.getByRole('heading', { name: 'Supplier bills' })).toBeVisible() }
async function fill(page: Page, number: string, total = '4120') {
  await page.getByRole('button', { name: '+ Add bill' }).click()
  const d = page.getByRole('dialog')
  await d.getByRole('combobox', { name: 'Supplier', exact: true }).fill('tryon')
  await d.getByRole('option', { name: 'Tryon Building Supply' }).getByRole('button').click()
  await d.getByLabel('Their invoice number').fill(number)
  await d.getByLabel('Total').fill(total)
  await d.getByLabel('Date on the bill').fill('2026-12-02')
  await d.getByRole('combobox', { name: 'Job', exact: true }).fill('bell')
  await d.getByRole('option', { name: /26-0041/ }).getByRole('button').click()
  return d
}

for (const width of [320, 0]) {
  test(`the list fits, late first, every tap big enough${width ? ` at ${width}` : ''}`, async ({ page }) => {
    if (width) await page.setViewportSize({ width, height: 640 })
    await mockSupplierBills(page)
    await open(page)
    const suppliers = page.getByTestId('supplier')
    await expect(suppliers).toHaveCount(5)
    await expect(suppliers.nth(0)).toContainText('Tryon Building Supply')
    await expect(suppliers.nth(0)).toContainText('$4,120 late')
    await suppliers.nth(0).getByRole('button').first().click()
    await suppliers.nth(1).getByRole('button').first().click()
    await expect(suppliers.nth(0).getByTestId('bill-line')).toHaveCount(3)
    await noSideways(page)
    await inside(page.getByTestId('suppliers'))
    for (const l of await page.getByTestId('bill-line').all()) {
      const [pill, facts] = [(await l.getByTestId('bill-pill').boundingBox())!, (await l.getByTestId('bill-facts-line').boundingBox())!]
      expect(pill.x + pill.width <= facts.x + 0.5 || pill.y + pill.height <= facts.y + 0.5).toBe(true) // never one over the other
    }
    await inside(page.getByTestId('bill-page-totals'))
    await bigEnough(page.locator('main'))
    await page.getByRole('searchbox').fill('raman 5520')
    await expect(suppliers).toHaveCount(1)
    await expect(page.getByTestId('bill-line')).toHaveCount(1)
    await page.getByRole('searchbox').fill('')
    await page.getByRole('button', { name: 'Show paid bills' }).click()
    await expect(page.getByTestId('paid-bills').getByTestId('bill-line')).toHaveCount(2)
    await noSideways(page)
  })
  test(`the form fits, fills the due date, and Save stays in reach${width ? ` at ${width}` : ''}`, async ({ page }) => {
    if (width) await page.setViewportSize({ width, height: 640 })
    const sent = await mockSupplierBills(page)
    await open(page)
    const d = await fill(page, '88300')
    await expect(d.getByLabel('Due', { exact: true })).toHaveValue('2027-01-10')
    await expect(d.getByText('Usually due the 10th of the next month.')).toBeVisible()
    await expect(d.getByTestId('bill-goes')).toHaveText('Goes to QuickBooks within about 10 minutes. Don’t type it there.')
    await noSideways(page)
    await inside(d)
    await bigEnough(d)
    await expect(d.getByRole('button', { name: 'Save bill' })).toBeInViewport()
    await d.getByRole('button', { name: 'Save bill' }).dblclick()
    await expect(d).toHaveCount(0)
    expect(sent.filter((s) => s.path === '/api/ops/bills').map((s) => s.body)).toEqual([expect.objectContaining({ action: 'enter', vendor_id: 'v1', bill_number: '88300', bill_date: '2026-12-02', due_date: '2027-01-10', amount: '4120', job_id: 'job-26-0041', cost_type: 'material' })])
  })
}

test('a file: asked first, sent next, saved last, then put on the bill', async ({ page }) => {
  const sent = await mockSupplierBills(page)
  await open(page)
  const d = await fill(page, '88301')
  await d.locator('input[type=file]').setInputFiles(PDF)
  await expect(d.getByText(PDF.name)).toBeVisible()
  await d.getByRole('button', { name: 'Save bill' }).click()
  await expect(d).toHaveCount(0)
  expect(sent.map((s) => s.path.split('/').pop() + (s.body.check_only ? ' check' : ''))).toEqual(['bills check', 'register', 'bills', 'finalize'])
  expect(sent[3].body).toMatchObject({ attachment_id: 'att1', job_cost_line_id: 'cl-new' })
})
test('a dropped file works like a picked one', async ({ page }) => {
  await mockSupplierBills(page)
  await open(page)
  await page.getByRole('button', { name: '+ Add bill' }).click()
  const data = await page.evaluateHandle(() => { const t = new DataTransfer(); t.items.add(new File(['x'], 'photo of bill.jpg', { type: 'image/jpeg' })); return t })
  await page.getByRole('button', { name: /Drop the bill here/ }).dispatchEvent('drop', { dataTransfer: data })
  await expect(page.getByText('photo of bill.jpg')).toBeVisible()
})
test('the file does not go through: nothing is saved, what was typed stays', async ({ page }) => {
  const sent = await mockSupplierBills(page, { uploadFails: true })
  await open(page)
  const d = await fill(page, '88302')
  await d.locator('input[type=file]').setInputFiles(PDF)
  await d.getByRole('button', { name: 'Save bill' }).click()
  await expect(d.getByRole('alert')).toHaveText('The file did not go through, so nothing was saved. Save again, or take the file off.')
  expect(sent.some((s) => s.body.action === 'enter' && !s.body.check_only)).toBe(false)
  await expect(d.getByLabel('Their invoice number')).toHaveValue('88302')
})
test('saved but the file did not attach: said, and tried again without a second bill', async ({ page }) => {
  const sent = await mockSupplierBills(page, { attachFails: 2 })
  await open(page)
  const d = await fill(page, '88303')
  await d.locator('input[type=file]').setInputFiles(PDF)
  await d.getByRole('button', { name: 'Save bill' }).click()
  await expect(d.getByText('The bill is saved, but')).toBeVisible()
  await d.getByRole('button', { name: 'Try the file again' }).click()
  await expect(d).toHaveCount(0)
  expect(sent.filter((s) => s.body.action === 'enter' && !s.body.check_only)).toHaveLength(1)
})

const question = async (page: Page, number: string, testId: string) => {
  const sent = await mockSupplierBills(page)
  await open(page)
  const d = await fill(page, number)
  await d.getByRole('button', { name: 'Save bill' }).click()
  const q = page.getByTestId(testId)
  await expect(q).toBeVisible()
  await noSideways(page)
  await inside(q)
  await bigEnough(q)
  await page.waitForTimeout(700)
  return { q, sent, last: () => sent.filter((s) => s.path === '/api/ops/bills').at(-1)!.body }
}
test('is this the bill for it? Yes ties it; the second half of a double tap is not an answer', async ({ page }) => {
  const { q, last } = await question(page, 'SAME', 'bill-question')
  await expect(q).toContainText('$4,120')
  await q.getByRole('button', { name: 'Yes, this is the bill for it' }).click()
  await expect(q).toHaveCount(0)
  expect(last()).toMatchObject({ tie: 'c1', tie_cents: 412000 })
})
test('another amount: it says the cost changes, and to what', async ({ page }) => {
  const { q } = await question(page, 'DIFF', 'bill-question')
  await expect(q.getByTestId('bill-differs')).toContainText('Yes: the cost goes from $3,980 to $4,120 (+$140).')
  await expect(q.getByRole('button', { name: 'Yes, change it to $4,120' })).toBeVisible()
  await expect(q.getByRole('button', { name: /Only part of it/ })).toHaveCount(0)
})
test('less than the cost: "only part of it" keeps the rest for the next bill', async ({ page }) => {
  const { q, last } = await question(page, 'LESS', 'bill-question')
  await expect(q.getByTestId('bill-differs')).toContainText('(−$5,880)')
  await expect(q.getByTestId('bill-differs')).toContainText('Only part of it: $4,120 billed, $5,880 still to come. The job’s total stays the same.')
  const look = (name: string) => q.getByRole('button', { name }).evaluate((e) => getComputedStyle(e).backgroundColor)
  expect(await look('Yes, change it to $4,120')).toBe(await look('Only part of it, more bills are coming')) // neither is the gold one
  await q.getByRole('button', { name: 'Only part of it, more bills are coming' }).click()
  await expect(q).toHaveCount(0)
  expect(last()).toMatchObject({ tie: 'c1', tie_cents: 1000000, part: true })
})
test('nearly the same number: both side by side; "another bill" saves it', async ({ page }) => {
  const { q, last } = await question(page, '123', 'bill-near')
  await expect(q.getByTestId('bill-compare')).toContainText('00123')
  await expect(q.getByTestId('bill-compare')).toContainText('Dec 19, 2026')
  await expect(q.getByTestId('bill-compare')).toContainText('Jan 10, 2027')
  await q.getByRole('button', { name: 'No, it’s another bill' }).click()
  await expect(q).toHaveCount(0)
  expect(last()).toMatchObject({ not: ['b1'] })
})
test('the top cards filter the list, and a second tap shows all again', async ({ page }) => {
  await mockSupplierBills(page)
  await open(page)
  const late = page.getByTestId('bill-page-totals').getByRole('button', { name: /^Late/ })
  await late.click()
  await expect(late).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('bill-line')).toHaveCount(2)
  await late.click()
  await expect(page.getByTestId('supplier')).toHaveCount(5)
  await page.getByTestId('supplier').last().getByRole('button').first().click()
  await expect(page.getByTestId('supplier').last()).toContainText('1 with no due date')
  await expect(page.getByTestId('bill-books')).toHaveText('QuickBooks: needs you')
})
test('several: pick one; No sends every one it said no to', async ({ page }) => {
  const { q, last } = await question(page, 'MANY', 'bill-question')
  await expect(q.getByRole('button', { name: 'Yes, this is the bill for it' })).toBeDisabled()
  await q.getByRole('radio').nth(2).check()
  await expect(q.getByRole('button', { name: 'Yes, change it to $4,120' })).toBeVisible()
  await q.getByRole('button', { name: 'No, it’s a new cost' }).click()
  await expect(q).toHaveCount(0)
  expect(last()).toMatchObject({ not: ['c1', 'c2', 'c3'] })
  expect(last().tie).toBeUndefined()
})
test('payroll approved it: it stops and says what to do; there is no Yes', async ({ page }) => {
  const { q } = await question(page, 'PAYROLL', 'bill-question')
  await expect(q.getByTestId('bill-payroll-stop')).toContainText('Payroll already approved this cost at $3,980.')
  await expect(q.getByRole('button', { name: /^Yes/ })).toHaveCount(0)
})
test('already entered: opens the bill that is there', async ({ page }) => {
  const { q } = await question(page, 'DUP', 'bill-entered')
  await q.getByRole('button', { name: 'Open that bill' }).click()
  await expect(page.getByRole('dialog').getByRole('link', { name: '26-0041, Marcus Bell' })).toBeVisible()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Record payment' })).toBeVisible()
})
test('over its order: asks, then goes through with the answer', async ({ page }) => {
  const { q, last } = await question(page, 'OVER', 'bill-over')
  await q.getByRole('button', { name: 'Yes, save it' }).click()
  await expect(q).toHaveCount(0)
  expect(last()).toMatchObject({ over_billed_cents: 212000 })
})

test('a new supplier: a name nearly the same asks first', async ({ page }) => {
  await mockSupplierBills(page)
  await open(page)
  await page.getByRole('button', { name: '+ Add bill' }).click()
  const box = page.getByRole('combobox', { name: 'Supplier', exact: true })
  await box.fill('Tryon Bulding Supply Co.')
  await page.getByRole('option', { name: /as a new supplier/ }).getByRole('button').click()
  const ask = page.getByRole('alertdialog')
  await expect(ask).toContainText('Is it Tryon Building Supply?')
  // The likely answer is the gold one, and a stray Enter lands on it.
  const [use, add] = [ask.getByRole('button', { name: 'Use Tryon Building Supply' }), ask.getByRole('button', { name: /^No, add/ })]
  await expect(use).toHaveClass(/look-btn-primary/)
  await expect(add).toHaveClass(/look-btn-secondary/)
  await expect(use).toBeFocused()
  await ask.getByRole('button', { name: 'Use Tryon Building Supply' }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Change supplier' })).toBeVisible()
  await expect(page.getByText('New supplier')).toHaveCount(0)
})
test('two long answers stay inside the question at every width', async ({ page }) => {
  await mockSupplierBills(page)
  await open(page)
  await page.getByRole('button', { name: '+ Add bill' }).click()
  await page.getByRole('combobox', { name: 'Supplier', exact: true }).fill('Queen City Gutters, Siding and Sheet Metal Co')
  await page.getByRole('option', { name: /as a new supplier/ }).getByRole('button').click()
  const ask = page.getByRole('alertdialog')
  await expect(ask).toBeVisible()
  for (const width of [320, 390, 639, 640, 768, 1024, 1352, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    const d = (await ask.boundingBox())!
    const rects = []
    for (const b of await ask.getByRole('button').all()) {
      const r = (await b.boundingBox())!
      expect(r.x, `left at ${width}`).toBeGreaterThanOrEqual(d.x + 16)
      expect(r.x + r.width, `right at ${width}`).toBeLessThanOrEqual(d.x + d.width - 16)
      expect(await b.evaluate((e) => e.scrollWidth - e.clientWidth), `label cut off at ${width}`).toBeLessThanOrEqual(0)
      rects.push(r)
    }
    const [plain, main] = rects
    expect(main.y + main.height, `one over the other at ${width}`).toBeLessThanOrEqual(plain.y) // the main one on top
  }
})
test('two short answers still sit side by side, the main one on the right', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 800 })
  await page.goto('/dev-harness/ui-kit')
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  const ask = page.getByRole('alertdialog')
  const [no, yes] = [(await ask.getByRole('button', { name: 'Cancel' }).boundingBox())!, (await ask.getByRole('button', { name: 'Confirm' }).boundingBox())!]
  expect(yes.y).toBeCloseTo(no.y, 0)
  expect(yes.x).toBeGreaterThan(no.x + no.width)
})
test('arrow down and Enter pick the supplier that is there, not "add new"', async ({ page }) => {
  await mockSupplierBills(page)
  await open(page)
  await page.getByRole('button', { name: '+ Add bill' }).click()
  const box = page.getByRole('combobox', { name: 'Supplier', exact: true })
  const change = page.getByRole('button', { name: 'Change supplier' })
  for (const keys of [['ArrowDown', 'Enter'], ['Enter']]) {
    await box.fill('tryon')
    await expect(page.getByRole('listbox', { name: 'Supplier' }).getByRole('option')).toHaveCount(2)
    for (const k of keys) await box.press(k)
    await expect(change).toBeVisible()
    await expect(page.getByText('New supplier')).toHaveCount(0)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await change.click()
  }
  // Nothing typed and nothing chosen: Enter picks nobody. Two down is still "add new".
  await box.press('Enter')
  await expect(box).toBeVisible()
  await box.fill('tryon')
  await box.press('ArrowDown')
  await box.press('ArrowDown')
  await expect(page.getByRole('option', { name: /as a new supplier/ })).toHaveAttribute('aria-selected', 'true')
})
test('dated before QuickBooks starts, or not connected: the form says it stays here', async ({ page }) => {
  await mockSupplierBills(page, { goesTo: { state: 'on', startDate: '2027-01-01' } })
  await open(page)
  await page.getByRole('button', { name: '+ Add bill' }).click()
  await page.getByLabel('Date on the bill').fill('2026-12-02')
  await expect(page.getByTestId('bill-goes')).toHaveText('Stays here. It is dated before Jan 1, 2027, the day sending to QuickBooks starts.')
})
test('nothing yet, a long list, look only, and before the update', async ({ page }) => {
  await mockSupplierBills(page)
  await open(page, 'supplier-bills-empty')
  await expect(page.getByText('No open bills')).toBeVisible()
  await expect(page.getByRole('button', { name: '+ Add bill' })).toHaveCount(1)
  await noSideways(page)
  await open(page, 'supplier-bills-many')
  await expect(page.getByTestId('supplier')).toHaveCount(64)
  await noSideways(page)
  await inside(page.getByTestId('suppliers'))
  await open(page, 'supplier-bills-look')
  await expect(page.getByRole('button', { name: '+ Add bill' })).toHaveCount(0)
  await open(page, 'supplier-bills-pending')
  await expect(page.getByText('Almost ready')).toBeVisible()
})
test('turning Trade bills on with QuickBooks connected asks where bills are typed', async ({ page }) => {
  const sent = await mockSupplierBills(page)
  await page.goto('/dev-harness/org-features')
  await page.getByRole('button', { name: /^Turn on Supplier bills/ }).click()
  const d = page.getByTestId('where-bills')
  await expect(d).toBeVisible()
  await bigEnough(d)
  await noSideways(page)
  await d.getByLabel(/^Here/).check()
  await expect(d.getByLabel('QuickBooks account for bills')).toHaveValue('x1')
  await d.getByRole('button', { name: 'Turn on Supplier bills' }).click()
  await expect(d).toHaveCount(0)
  expect(sent.map((s) => s.path)).toEqual(['/api/admin/quickbooks/mapping', '/api/admin/settings'])
  expect(sent[0].body).toMatchObject({ confirm: true, startDate: '2026-01-01', bills: { enabled: true, expenseAccountId: 'x1' } })
  expect(sent[1].body).toMatchObject({ type: 'features', features: { tradeBills: true } })
})
