import { chromium, type Page } from '@playwright/test'
import { PHONE_API } from './e2e/phone-fixtures'
import { HARNESS_INSTALL_SCHEDULE } from './e2e/fixtures'
const OUT = '/home/claude/builder/shots/trade-bills'
const H = 'http://localhost:3123/dev-harness'
const json = (b: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(b) })
const flags = { permissions: ['admin:full_access'], effectivePermissions: ['admin:full_access'], role: 'owner', flags: { features: {} } }
const step = async (n: string, f: () => Promise<unknown>) => f().catch((e) => console.log('FAILED', n, String(e.message).slice(0, 300)))
async function main() {
  for (let i = 0; i < 100; i++) { if (await fetch(`${H}/phone-admin-subs`).then((r) => r.ok).catch(() => false)) break; await new Promise((r) => setTimeout(r, 2000)) }
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' })
  for (const [tag, w, h] of [['desktop', 1440, 900], ['phone', 390, 844], ['small', 320, 640]] as const) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 500, isMobile: w < 500 })
    const p: Page = await ctx.newPage()
    p.on('pageerror', (e) => console.log(tag, 'PAGEERROR', e.message.slice(0, 200)))
    const base = async () => { await p.unrouteAll(); await p.route('**/api/**', (r) => { const k = new URL(r.request().url()).pathname; return r.fulfill(json((PHONE_API as Record<string, unknown>)[k] ?? (k.includes('effective-permissions') ? flags : {}))) }) }
    const shot = async (n: string) => { console.log(tag, n, 'sideways', await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)); await p.screenshot({ path: `${OUT}/${n}-${tag}.png` }) }
    await base()
    await step('list', async () => {
      await p.goto(`${H}/phone-admin-subs`, { timeout: 240000 }); await p.waitForSelector('text=20 total', { state: 'attached' }); await p.waitForTimeout(1200)
      const pill = p.getByRole('button', { name: /^Papers for/ }).locator('visible=true').first()
      await pill.evaluate((e) => e.scrollIntoView({ block: 'center' })); await shot('1-list')
      await p.getByRole('button', { name: /^Papers for .*: 2 papers expired/ }).locator('visible=true').first().click(); await p.waitForSelector('text=A paper is good through the day it expires'); await shot('2-papers')
      if (w < 500) { await p.getByRole('button', { name: /^Insurance/ }).click(); await p.waitForTimeout(200) }
      await p.evaluate(() => { const d = document.querySelector('[role=dialog]')!; d.scrollTop = innerWidth < 500 ? 0 : d.scrollHeight }); await shot(w < 500 ? '3-papers-open' : '3-papers-bottom')
      await p.getByRole('button', { name: 'Close' }).click(); await p.getByText('Don’t schedule a crew with out-of-date papers').evaluate((e) => e.scrollIntoView({ block: 'center' })); await shot('4-owner-setting')
    })
    await step('work order', async () => { await p.goto(`${H}/phone-work-order-new`); await p.waitForSelector('text=Create Work Order'); await p.waitForTimeout(600); await p.getByRole('radio').last().check(); await p.locator('select').filter({ hasText: 'Select sub-contractor' }).selectOption({ index: 1 }); await p.getByText('is only good to Dec 1, 2026').evaluate((e) => e.scrollIntoView({ block: 'center' })); await shot('5-work-order') })
    for (const block of [false, true]) await step('board', async () => {
      const ended = { insurance_expiry: '2026-12-01', workers_comp_expiry: null, license_expiry: null, askMissing: true, block }
      await p.route('**/api/ops/install-schedule?*', (r) => r.fulfill(json({ ...HARNESS_INSTALL_SCHEDULE, subs: HARNESS_INSTALL_SCHEDULE.subs.map((x, i) => ({ ...x, papers: i ? { ...ended, insurance_expiry: null } : ended })) })))
      await p.route('**/api/ops/install-schedule/assign', (r) => r.fulfill(json({ trade: {}, calendar: 'synced', subNotified: true })))
      await p.goto(`${H}/ops-schedule`); await p.waitForTimeout(2500)
      if (w < 500) { await p.getByRole('button', { name: /^Not assigned/ }).first().click(); await p.waitForSelector('[role=dialog] >> text=26-0044') }
      await p.waitForTimeout(400); await shot(block ? '6b-board-block' : '6-board')
      await p.getByRole('button', { name: /^(Move|Schedule) .*…$/ }).locator('visible=true').first().click(); await p.waitForSelector('[role=radiogroup][aria-label=Crew]')
      await p.locator('[role=radiogroup][aria-label=Crew] [role=radio]').first().click(); await p.waitForTimeout(300)
      await p.locator('[role=radiogroup][aria-label=Crew]').last().evaluate((e) => e.scrollIntoView({ block: 'center' })); await shot(block ? '8b-move-sheet-block' : '8-move-sheet')
      if (!block) { await p.getByRole('button', { name: /^Book / }).last().click(); await p.waitForTimeout(500); await shot('8c-book-asks') }
    })
    await step('popup', async () => {
      await p.route('**/api/ops/jobs/j4/trades', (r) => r.fulfill(json({ canEdit: true, orgTrades: [{ slug: 'framing', label: 'Framing', active: true }], trades: [{ id: 'c4', trade: 'framing', status: 'scheduled', scheduled_date: '2027-01-04', install_days: 1, assigned_sub_id: 's1', scheduled_time_start: null }] })))
      await p.route('**/api/ops/scheduling-assignees', (r) => r.fulfill(json({ subs: [{ id: 's1', company_name: 'Peak Framing', services: ['Framing'], papers: { insurance_expiry: '2026-12-01', workers_comp_expiry: null, license_expiry: null } }, { id: 's2', company_name: 'Elm Carpentry', services: ['Framing'], papers: { insurance_expiry: '2027-12-01', workers_comp_expiry: null, license_expiry: null } }] })))
      await p.goto(`${H}/development-board-13-detail`); await p.getByTestId('lot-card').filter({ hasText: 'Lot 4' }).getByTestId('lot-schedule').click(); await p.waitForSelector('[data-testid=schedule-modal]'); await p.waitForTimeout(400)
      await p.getByText('is only good to').evaluate((e) => e.scrollIntoView({ block: 'center' })); await shot('9-schedule-popup')
    })
    await step('vendors', async () => {
      await p.route('**/api/admin/suppliers', (r) => r.fulfill(json({ linksOn: true, crewNames: { a: 'Peak Framing', b: 'Elm Drywall' }, unlinkedSubs: [{ id: 'b', name: 'Elm Drywall', services: [] }], suppliers: [{ id: 'v1', name: 'Peak Framing LLC', active: true, vendor_type: 'sub', sub_contractor_id: 'a', order_email: 'bids@peak.test', log: [] }, { id: 'v2', name: 'Elm Drywall & Paint', active: true, vendor_type: 'sub', sub_contractor_id: null, order_email: null, log: [] }] })))
      await p.goto(`${H}/suppliers-admin`); await p.waitForSelector('text=Peak Framing LLC'); await p.waitForTimeout(600); await shot('7-vendor-link')
    })
    await ctx.close()
  }
  await b.close()
}
main().catch((e) => { console.error(e); process.exit(1) })
