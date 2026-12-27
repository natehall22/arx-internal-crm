#!/usr/bin/env node
// Retakes the sales page's product pictures (public/brand/screens) from the real components at /dev-harness/front-shots.
// Start the dev server first (port 3111, the harness's fake Supabase address), then: node scripts/front-shots.mjs
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
import sharp from 'sharp'

const BASE = process.env.FRONT_BASE ?? 'http://localhost:3111'
const OUT = 'public/brand/screens'
// sold, materials, labor: the same sample job as components/landing/front/copy.ts
const COMPANY = { lawn: 'Sample Lawn', cleaning: 'Sample Wash', service: 'Sample Air', builder: 'Sample Homes', roofing: 'Sample Roof' }
const JOBS = { lawn: [2480, 610, 720], cleaning: [640, 45, 180], service: [1850, 780, 300], builder: [412000, 148000, 200000], roofing: [9850, 3100, 2390, 420] }
const SHOTS = [
  { name: 'office', screen: 'office', width: 920, height: 820 },
  { name: 'office-phone', screen: 'office', width: 360, height: 700 },
  { name: 'crew', screen: 'crew', width: 360, height: 780 },
  { name: 'owner', screen: 'owner', width: 420, height: 900, element: true, scale: 3 },
  // the same card at a phone's own width, so its words are not shrunk there
  { name: 'owner-phone', screen: 'owner', width: 360, height: 900, element: true, scale: 3 },
]

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {})
for (const [trade, [, materials, labor, other = 0]] of Object.entries(JOBS)) {
  if (process.env.ONLY && trade !== process.env.ONLY) continue
  for (const shot of SHOTS) {
    const page = await browser.newPage({ viewport: { width: shot.width, height: shot.height }, deviceScaleFactor: shot.scale ?? 2, reducedMotion: 'reduce', colorScheme: 'light' })
    const json = (body) => (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    await page.route('http://127.0.0.1:9/**', json([]))
    // every list the job page asks for, empty
    const none = Object.fromEntries(['orders', 'purchaseOrders', 'pos', 'vendors', 'suppliers', 'photos', 'notes', 'documents', 'files', 'trades', 'orgTrades', 'workOrders', 'users', 'items', 'lines', 'payments', 'invoices', 'categories', 'cards', 'blockers', 'warnings', 'announcements'].map((k) => [k, []]))
    await page.route('**/api/**', json(none))
    await page.route('**/api/me/effective-permissions', json({ role: 'owner', fullAccess: true, permissions: [], org: { name: COMPANY[trade] } }))
    await page.route('**/cost-lines', json({ costLines: [], summary: { materials, labor, other, total: materials + labor + other, dealerFeeLine: 0, lineCount: 3, hasMaterials: true, hasLabor: true, hasUnreviewed: false } }))
    await page.route('**/commission', json({ commission: { cents: 0, source: 'estimate' } }))
    // the sample morning: Thursday, Mar 11, 9:45 in the company's time zone, so the crew's job clock reads true
    await page.clock.setFixedTime(new Date('2027-03-11T14:45:00Z'))
    await page.goto(`${BASE}/dev-harness/front-shots?s=${shot.screen}&t=${trade}`, { waitUntil: 'networkidle', timeout: 240_000 })
    await page.waitForTimeout(1200)
    await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' })
    const target = shot.element ? page.locator('[data-job-tab="money"]', { has: page.getByRole('heading', { name: 'Financials' }) }) : page
    // no commission plan in the sample: its empty "$0.00" row says nothing to a buyer
    if (shot.element) await page.getByText('Commission (estimate)', { exact: true }).evaluate((el) => el.parentElement.remove())
    // the sample company has no referral partners: its top bar has no button for them
    await page.evaluate(() => document.querySelectorAll('[aria-label="+ Partner"]').forEach((el) => el.remove()))
    const png = await target.screenshot()
    const info = await sharp(png).webp({ quality: 82 }).toFile(`${OUT}/${shot.name}-${trade}.webp`)
    console.log(shot.name, trade, info.width, info.height, info.size)
    await page.close()
  }
}
await browser.close()
