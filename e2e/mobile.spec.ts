import { expect, test, type Locator, type Page } from '@playwright/test'

import { REPORT_TEMPLATES } from '../lib/reporting/templates'
import { HARNESS_CLOCK_STATE_FLOW, HARNESS_CLOCK_STATE_FLOW_IN, HARNESS_CATEGORIES, JOB_SETUP_TRADES, HARNESS_TRADES_0037, HARNESS_PAYMENTS_0037, SUPPLIER_VIEW_0037, HARNESS_INCENTIVES, HARNESS_POINTS_BOARD, HARNESS_SISU_CONTEST, harnessPerson, HARNESS_LEADERBOARD, HARNESS_INSIDE_SALES, HARNESS_INSTALL_SCHEDULE, SCHEDULE_TEST_DAY, HARNESS_PARTNERS, HARNESS_APPOINTMENTS, HARNESS_APPOINTMENT_STATS, HARNESS_THREAD, HARNESS_PROPOSALS, HARNESS_LEADS, HARNESS_PIPELINE_STATS, ANNOUNCEMENTS, BANNER, DEFAULT_PLANS, COST_LINES, SUPPLIERS, PAY_WEEK, WEEK_PAID_AS, PERSON_PAID_AS, PAY_YEAR, PAY_YEAR_WEEKS, MY_PAY, REPORT_RESULT, SALE_CREDIT, SUPPLIER_PREVIEW, SUPPLIER_VIEW, PO_LIST, PO_LIST_SOLD, PO_PREVIEW, PO_DRAFT_SAVED, TEMPLATE_META, USERS, HARNESS_OWNER_CANDIDATES, HARNESS_CUSTOM_FIELDS, HARNESS_PROPERTIES, HARNESS_SERVICE_PLANS, HARNESS_VISITS, HARNESS_PLAN_TEMPLATES, HARNESS_TEMPLATE_DETAIL, HARNESS_READY_TO_BILL, HARNESS_HOURS_TO_BILL, HARNESS_JOB_HOURLY, HARNESS_HOURLY_SETTINGS, HARNESS_CREW_INCENTIVES, HARNESS_CUSTOMER_INVOICES, HARNESS_ALL_INVOICES, HARNESS_NEW_INVOICE_OFFER, HARNESS_CLOCK_STATE, HARNESS_CLOCK_STATE_DAY, HARNESS_CLOCK_STATE_DAY_LATE, HARNESS_CLOCK_STATE_MEMBER, HARNESS_CLOCK_STATE_IN, HARNESS_JOB_CLOCK_SELF, HARNESS_TIME_WEEK, HARNESS_CREW_SETUP, JOB_SPLIT, PAY_WEEK_SCHEDULE, PAY_WEEK_SCHEDULE_PREVIEW, HARNESS_JOBBER_STATE, HARNESS_JOBBER_DONE, HARNESS_JOBBER_DONE_CARDS, HARNESS_JOBBER_RUN, HARNESS_SIGNED_RUN, HARNESS_SIGNED_STATE, HARNESS_SIGNED_HELD, HARNESS_BUDGET, HARNESS_SELECTIONS, HARNESS_SCHEDULE, HARNESS_SCHEDULE_EMPTY, HARNESS_DAILY_LOGS, HARNESS_DASHBOARD_CARDS_API, HARNESS_TEAM_STATS, HARNESS_ALL_WORK, HARNESS_BILLABLE, HARNESS_BATCH_DOC, HARNESS_SIGNING_REQUESTS, HARNESS_SIGNING_REQUESTS_IN_ORDER, HARNESS_SIGNING_DETAIL_IN_ORDER, HARNESS_SEND_TEMPLATES_IN_ORDER, HARNESS_SEND_TEMPLATE_IN_ORDER, HARNESS_ADMIN_INCENTIVES, HARNESS_HAND_OUT } from './fixtures'
import { harnessProfile } from './team-fixtures'
import { PHONE_API } from './phone-fixtures'
import { CREW_COACHING } from './crew-coaching-fixtures'

/** The phone Customer File shows the newest two notes; "Earlier notes" opens the rest and the composer. A computer has both already. */
async function openPhoneNotes(p: Page) {
  if (p.viewportSize()!.width >= 1024) return
  const composer = p.getByRole('textbox', { name: 'Message' })
  if (await composer.count()) return
  await p.getByRole('button', { name: 'Earlier notes' }).click()
  await composer.waitFor()
}

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** A day N days after the Schedule tests' day, as the Schedule labels it ("Fri, Nov 13") and as YYYY-MM-DD. */
const dayIn = (n: number) => {
  const d = new Date(`${SCHEDULE_TEST_DAY}T12:00:00`)
  d.setDate(d.getDate() + n)
  return d
}
const ymdIn = (n: number) => { const d = dayIn(n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const dayLabelIn = (n: number) => dayIn(n).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

/** The install schedule as a tiny server: assign really books the card, so the board's re-read agrees. `hold` keeps the save out until release(). */
async function statefulBoard(p: Page, opts: { hold?: boolean; holidays?: Record<string, string> } = {}) {
  const board = JSON.parse(JSON.stringify(HARNESS_INSTALL_SCHEDULE)) as typeof HARNESS_INSTALL_SCHEDULE & { scheduled: Array<Record<string, unknown>>; unscheduled: Array<Record<string, unknown>>; holidays?: Record<string, string> }
  board.holidays = opts.holidays ?? {}
  let release: () => void = () => undefined
  const held = opts.hold ? new Promise<void>((r) => (release = r)) : Promise.resolve()
  await p.route('**/api/ops/install-schedule?*', (route) => route.fulfill(json(board)))
  await p.route('**/api/ops/install-schedule/assign', async (route) => {
    const b = route.request().postDataJSON() as { workOrderId: string; subId: string | null; scheduledDate: string; installDays?: number }
    await held
    const q = board.unscheduled.find((u) => u.id === b.workOrderId)
    if (q) {
      board.unscheduled = board.unscheduled.filter((u) => u !== q)
      board.scheduled.push({ ...q, scheduled_date: b.scheduledDate, scheduled_time_start: null, install_days: b.installDays ?? 1, assigned_sub_id: b.subId, status: 'scheduled' })
    }
    return route.fulfill(json({ calendar: 'pending', quiet: true }))
  })
  return { board, release: () => release() }
}

/** Under 1360px a computer starts with Not assigned folded to a tab (useTrayDock); open it. */
async function openFoldedTray(p: Page) {
  const tab = p.getByRole('button', { name: /^Show Not assigned/ })
  if (await tab.isVisible()) await tab.click()
}

/** A phone keeps the schedule's Today, Filters, Send schedule and less-used actions behind ⋯ (ScheduleToolbar). */
async function openScheduleTools(p: Page) {
  const tools = p.getByRole('button', { name: /^Schedule tools/ })
  if ((await tools.isVisible()) && (await tools.getAttribute('aria-expanded')) !== 'true') await tools.click()
}

async function mockApi(page: Page) {
  await page.route('**/api/me/effective-permissions', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ role: 'owner', fullAccess: true, permissions: [], org: { name: 'Summit Lawn Care', logoHref: null, logoDarkHref: null } }) }))
  // Any direct Supabase call from a component (browser client) gets an empty answer.
  await page.route('http://127.0.0.1:9/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const p = url.pathname
    const m = route.request().method()
    if (/\/api\/ops\/jobs\/[^/]+\/payments$/.test(p)) return route.fulfill(json({ payments: [{ id: 'pay1', job_id: 'job-1', paid_at: '2026-10-10', amount_cents: 1632500, payment_type: 'final', method: 'financing', payer: 'financing', note: null, created_at: '2026-10-10T12:00:00Z', created_by: 'u1', funding_status: 'cleared' }], collected_cents: 1632500, collected_dollars: 16325, sale_amount_cents: 1632500, sale_amount_dollars: 16325, remaining_cents: 0, remaining_dollars: 0, payment_count: 1, paid_in_full: true, paid_by_payments: true }))
    if (/\/api\/ops\/jobs\/[^/]+\/history$/.test(p)) return route.fulfill(json({ entries: [{ id: 'h1', source: 'status', at: '2026-11-23T21:12:00Z', by: 'Dana Whitfield', lines: ['Status: Sold → Scheduled'], note: null }, { id: 'h2', source: 'schedule', at: '2026-11-22T15:00:00Z', by: null, lines: ['Gutters date: 2026-11-04 → 2026-11-06'], note: 'Moved by the crew (phone link)' }], hasMore: false, startsAt: '2026-11-20T12:00:00Z' }))
    if (/\/api\/ops\/jobs\/[^/]+\/notes$/.test(p)) return route.fulfill(json({ notes: [{ id: 'n1', note: 'Customer asked for the crew to park on the street, not the driveway. @Stevo Potts please confirm the dumpster drop.', is_internal: true, created_at: '2026-10-11T14:00:00Z', user: { full_name: 'Nathan Hall' } }] }))
    if (/\/api\/ops\/jobs\/[^/]+\/lot-work$/.test(p)) return route.fulfill(json({ lines: [{ id: 'l1', jobId: 'j1', itemId: 'i1', description: 'Sod install', unit: 'yard', qty: 12.5, unitPriceCents: 900, listPriceCents: 900, totalCents: 11250, taxable: false, lineDate: '2026-11-28', addedBy: 'u1', addedByName: 'Dana Whitfield', priceReason: null, invoiceId: null, locked: false }], workToBillCents: 11250, po: null, canEdit: true, mayChangePrice: true, catalog: [{ id: 'i1', name: 'Sod install', unit: 'yard', unitPriceCents: 900, options: [], breaks: [{ minQty: 10, priceCents: 850 }], smallOrder: { belowQty: 5, priceCents: 7500, label: 'Small order charge' } }] }))
    if (/\/api\/ops\/jobs\/[^/]+\/trades$/.test(p)) return route.fulfill(json({ trades: [] }))
    if (p === '/api/ops/purchase-orders/items') return route.fulfill(json({ items: [] }))
    if (/\/api\/ops\/purchase-orders\/[^/]+\/preview$/.test(p)) return route.fulfill(json(PO_PREVIEW))
    if (/\/api\/ops\/purchase-orders\/[^/]+\/(send|receive|acknowledge|bills)$/.test(p)) return route.fulfill(json({ ok: true }))
    if (p === '/api/ops/purchase-orders') return route.fulfill(json(m === 'POST' ? PO_DRAFT_SAVED : url.search.includes('job-sold') ? PO_LIST_SOLD : PO_LIST))
    if (p.endsWith('/supplier-orders/preview')) return route.fulfill(json(SUPPLIER_PREVIEW))
    if (p.endsWith('/supplier-orders')) return route.fulfill(json(SUPPLIER_VIEW))
    if (p.endsWith('/cost-lines')) return route.fulfill(json(COST_LINES))
    if (p === '/api/reports/run') return route.fulfill(json(m === 'GET' ? TEMPLATE_META(REPORT_TEMPLATES.filter((t) => !t.finance || true)) : REPORT_RESULT))
    if (p === '/api/reports/saved') return route.fulfill(json({ reports: [{ id: 's1', name: 'Inspections Scheduled', spec: REPORT_TEMPLATES[0].spec, schedule: 'daily', created_by: 'u1' }], me: 'u1' }))
    if (p === '/api/announcements/active') return route.fulfill(json(BANNER))
    if (p === '/api/admin/announcements') return route.fulfill(json(ANNOUNCEMENTS))
    if (p === '/api/admin/quote-approval') return route.fulfill(json({ settings: { depositMode: 'percent', depositPercent: 10, depositFixedCents: 0, linkDays: 30, terms: 'Quotes are good for 30 days.' } }))
    if (p === '/api/admin/suppliers') return route.fulfill(json(SUPPLIERS))
    if (p === '/api/admin/payroll/pay-week') return route.fulfill(json(PAY_WEEK))
    if (p === '/api/admin/payroll/pay-week/job-split') return route.fulfill(json(JOB_SPLIT))
    if (p === '/api/admin/payroll/pay-week/schedule') return route.fulfill(json(m === 'GET' ? PAY_WEEK_SCHEDULE : PAY_WEEK_SCHEDULE_PREVIEW))
    if (p === '/api/commissions/weekly') return route.fulfill(json({ pay: MY_PAY_NOW }))
    if (p === '/api/me/pay') return route.fulfill(json(MY_PAY))
    if (p === '/api/sisu/leaderboard') return route.fulfill(json(url.searchParams.get('metric') === 'points' ? HARNESS_POINTS_BOARD : HARNESS_LEADERBOARD))
    if (/^\/api\/sisu\/people\/[^/]+\/photo$/.test(p)) return route.fulfill({ path: 'e2e/assets/prizes/cap.jpg', contentType: 'image/jpeg' })
    if (p === '/api/ops/install-schedule') return route.fulfill(json(HARNESS_INSTALL_SCHEDULE))
    if (p === '/api/referral-partners') return route.fulfill(json(HARNESS_PARTNERS))
    if (p === '/api/pipeline/stats') return route.fulfill(json(url.searchParams.get('tile') ? HARNESS_PIPELINE_STATS.tile : url.searchParams.get('view') === 'deals' ? HARNESS_PIPELINE_STATS.deals : HARNESS_PIPELINE_STATS.leads))
    if (p === '/api/appointments/stats') return route.fulfill(json(HARNESS_APPOINTMENT_STATS))
    if (p === '/api/appointments') return route.fulfill(json(HARNESS_APPOINTMENTS))
    if (p === '/api/proposals') return route.fulfill(json(HARNESS_PROPOSALS))
    if (p === '/api/leads') return route.fulfill(json(HARNESS_LEADS))
    if (p === '/api/opportunities') return route.fulfill(json({ opportunities: [{ id: 'o1', lead_id: 'l2', customer_id: 'c2', owner_user_id: 'u1', address_text: '88 Oak Ave, Kannapolis NC', project_type: 'roofing', status: 'open', created_at: '2026-10-19T12:00:00Z', customers: { name: 'Bill Cox' }, leads: { homeowner_name: 'Bill Cox' }, users: { full_name: 'Sam Closer' }, inspection_outcome: null, inspection_notes: null, inspection_date: null }, { id: 'o2', lead_id: null, customer_id: 'c1', owner_user_id: 'u1', address_text: '1423 Maple Ridge Dr, Concord NC', project_type: 'roofing', status: 'won', created_at: '2026-10-01T12:00:00Z', customers: { name: 'Ashley Gaines' }, leads: null, users: { full_name: 'Nathan Hall' }, inspection_outcome: 'sale', inspection_notes: null, inspection_date: null }] }))
    if (p === '/api/opportunities/inside-sales') return route.fulfill(json(HARNESS_INSIDE_SALES))
    if (p === '/api/inspections/outcomes') return route.fulfill(json({ outcomes: [] }))
    if (/\/api\/threads\/[^/]+\/messages$/.test(p)) return route.fulfill(json(m === 'POST' ? { message: HARNESS_THREAD.messages[0] } : HARNESS_THREAD))
    if (/\/api\/threads\/[^/]+\/mentionable$/.test(p)) return route.fulfill(json({ users: [{ id: 'u3', full_name: 'Riley Ops' }, { id: 'u1', full_name: 'Jordan Setter' }] }))
    if (/\/api\/threads\/[^/]+\/read$/.test(p)) return route.fulfill(json({ ok: true }))
    if (p === '/api/file-prefs') return route.fulfill(json({ ok: true }))
    if (p.endsWith('/sale-credit')) return route.fulfill(json(SALE_CREDIT))
    if (p === '/api/referral-partners/summary') return route.fulfill(json({ assigned_count: 9, opening_soon: [{ id: 'rp1', name: 'Concord Realty Group', days_until_open: 3 }], opening_soon_count: 1, jobs_this_month: 2, jobs_prev_month_to_date: 1, open_count: 4 }))
    if (p === '/api/admin/comp-plans/defaults') return route.fulfill(json(DEFAULT_PLANS))
    if (p === '/api/users') return route.fulfill(json(USERS))
    if (p.includes('/effective-permissions')) return route.fulfill(json({ permissions: [], fullAccess: true, org: { name: 'Summit Lawn Care', logoHref: null, logoDarkHref: null } }))
    return route.fulfill(json({}))
  })
}

/** Open one of the job page's tabs by its key (the address words: crews = Production, notes = Activity). */
async function openJobTab(p: Page, key: 'crews' | 'materials' | 'money' | 'files' | 'notes') {
  const tab = p.locator(`#job-tab-${key}`)
  // The bar is in the server HTML, so on a cold dev server a tap can land before React is listening: tap until it takes.
  await expect(async () => {
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 1000 })
  }).toPass({ timeout: 15_000 })
}

/** The Schedule & Crews card: the "Add a trade" select and every control in it stay inside the card's right edge. */
async function expectTradesCardContained(p: Page, afterReload?: () => Promise<void>, opts: { addCost?: boolean } = {}) {
  await p.route('**/api/ops/jobs/*/trades', (route) => route.fulfill(json({ ...HARNESS_TRADES_0037, canEdit: true, orgTrades: [...HARNESS_TRADES_0037.orgTrades, { slug: 'long', label: 'Soft wash, pressure washing and exterior cleaning', active: true }] })))
  await p.reload()
  await afterReload?.()
  await p.waitForSelector('#add-trade')
  const bad = await p.evaluate(() => {
    const card = document.getElementById('job-trades') as HTMLElement
    const c = card.getBoundingClientRect()
    return Array.from(card.querySelectorAll('select, input, button')).filter((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && (r.right > c.right + 0.5 || r.left < c.left - 0.5)
    }).map((el) => `${el.tagName.toLowerCase()} ${(el.textContent || (el as HTMLElement).id).trim().slice(0, 20)}`)
  })
  expect(bad, `controls past the Schedule & Crews card edge:\n${bad.join('\n')}`).toEqual([])
  if (opts.addCost) {
    // The crew row's "Add cost" (billing viewers only) is there and a 44px tap target.
    await p.locator('#job-trades').getByTestId('crew-more').first().locator('summary').click()
    const btn = p.locator('#job-trades').getByRole('button', { name: 'Add cost' }).first()
    await expect(btn).toBeVisible()
    expect((await btn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43.5)
  }
}

/** Answers for a job shaped like 26-0037. Registered after mockApi, so these win. */
async function mockJob0037(page: Page) {
  await page.route('**/api/ops/jobs/*/trades', (route) => route.fulfill(json(HARNESS_TRADES_0037)))
  await page.route('**/api/ops/jobs/*/payments', (route) => route.fulfill(json(HARNESS_PAYMENTS_0037)))
  await page.route('**/api/ops/jobs/*/supplier-orders', (route) => route.fulfill(json(SUPPLIER_VIEW_0037)))
  await page.route('**/api/ops/jobs/*/run-sheet/email', (route) => route.fulfill(json({ recipients: [{ email: 'sparky@example.test', name: 'Sparky Roofing LLC' }] })))
}

/** On a phone a list's view and filters sit in the "Filters" sheet: open it when the page has that button (a computer shows them in a row). */
async function openFilters(p: Page) {
  const button = p.getByRole('button', { name: /^Filters/ })
  if (await button.isVisible() && (await button.getAttribute('aria-expanded')) !== 'true') await button.click()
}
/** Money reports sit on top, so on a phone the Sales group is opened first. */
async function openSalesByCloser(p: import('@playwright/test').Page) {
  await p.getByRole('button', { name: /^Sales \d/ }).click()
  await p.getByRole('button', { name: 'Sales by closer' }).click()
}

/** Pick a saved view the way a person does, then close the sheet with its "Show N …" button. */
async function pickView(p: Page, label: string) {
  await openFilters(p)
  await p.getByLabel('Saved views').locator('visible=true').selectOption({ label })
  const show = p.getByRole('button', { name: /^Show \d/ })
  if (await show.isVisible()) await show.click()
}

/** Pipeline stage tabs: the server turned them on, so the Leads / Opportunities pages show the tab bar and one stage each (won deals are customers: neither tab). */
async function mockPipelineTabs(page: Page) {
  await page.route('**/api/leads?**', (route) => route.fulfill(json({ ...HARNESS_LEADS, pipeline: { tabs: true, deals: [{ id: 'od1', name: 'Riley Nguyen', phone: '(704) 555-0111', email: null, address_text: '12 Elm St', status: 'open', owner_name: 'Sam Closer', created_at: '2026-10-19T12:00:00Z' }] } })))
  await page.route('**/api/opportunities?**', (route) => route.fulfill(json({
    pipeline: { tabs: true, canViewLeads: true },
    opportunities: [
      { id: 'o1', lead_id: 'l2', customer_id: 'c2', owner_user_id: 'u1', address_text: '88 Oak Ave, Kannapolis NC', project_type: 'roofing', status: 'open', created_at: '2026-10-19T12:00:00Z', customers: { name: 'Bill Cox' }, leads: { homeowner_name: 'Bill Cox' }, users: { full_name: 'Sam Closer' }, inspection_outcome: null, inspection_notes: null, inspection_date: null, list_stage: 'opportunity', quote_sent: true },
      { id: 'o2', lead_id: null, customer_id: 'c1', owner_user_id: 'u1', address_text: '1423 Maple Ridge Dr, Concord NC', project_type: 'roofing', status: 'won', created_at: '2026-10-01T12:00:00Z', customers: { name: 'Ashley Gaines' }, leads: null, users: { full_name: 'Nathan Hall' }, inspection_outcome: 'sale', inspection_notes: null, inspection_date: null, list_stage: 'won', quote_sent: true },
    ],
  })))
}

/**
 * Measure yard: Google Maps is replaced by a tiny stand-in served for the maps script. A click on the map div is a tap
 * (1 px = 0.000001 degree); computeArea / computeLength are planar maths on the same numbers, so areas are checkable.
 * Markers are listed on window.__yardMarkers so a test can "drag" one.
 */
const YARD_MAPS_STUB = `(function () {
  class LatLng { constructor(a, b) { this._a = a; this._b = b } lat() { return this._a } lng() { return this._b } }
  const ll = (p) => (p instanceof LatLng ? p : new LatLng(p.lat, p.lng))
  class Base { constructor(o) { this.o = o || {}; this.l = {} } addListener(n, f) { (this.l[n] = this.l[n] || []).push(f); return { remove() {} } } emit(n, e) { (this.l[n] || []).forEach((f) => f(e)) } setMap(m) { this.map = m } }
  const at = (m, x, y) => { const r = m.div.getBoundingClientRect(); return new LatLng(m.c.lat() - (y - r.height / 2) * 1e-6, m.c.lng() + (x - r.width / 2) * 1e-6) }
  class Map extends Base {
    constructor(div, o) { super(o); this.c = ll(o.center); this.z = o.zoom; window.__yardMapObj = this; div.style.background = '#556b2f'; this.div = div; const self = this
      div.addEventListener('click', (ev) => { const r = div.getBoundingClientRect(); self.emit('click', { latLng: at(self, ev.clientX - r.left, ev.clientY - r.top) }) }) }
    setOptions(o) { Object.assign(this.o, o); window.__yardCursor = o.draggableCursor } getCenter() { return this.c } setCenter(c) { this.c = ll(c) } setZoom(z) { this.z = z; window.__yardZoom = z } getZoom() { return this.z } fitBounds(b, pad) { window.__yardFit = { pad } }
  }
  class Marker extends Base { constructor(o) { super(o); this.map = o.map; window.__yardMarkers = window.__yardMarkers || []; window.__yardMarkers.push(this) } setMap(m) { this.map = m; if (!m) window.__yardMarkers = (window.__yardMarkers || []).filter((x) => x !== this) } }
  class Poly extends Base { constructor(o) { super(o); this.map = o.map; window.__yardPolys = window.__yardPolys || []; window.__yardPolys.push(this) } setMap(m) { this.map = m; if (!m) window.__yardPolys = (window.__yardPolys || []).filter((x) => x !== this) } }
  class OverlayView { setMap(m) { this.m = m } getPanes() { return null }
    getProjection() { const m = this.m; return { fromContainerPixelToLatLng: (p) => at(m, p.x, p.y), fromLatLngToContainerPixel: (q) => { const r = m.div.getBoundingClientRect(); return { x: r.width / 2 + (q.lng() - m.c.lng()) / 1e-6, y: r.height / 2 - (q.lat() - m.c.lat()) / 1e-6 } } } } }
  class Bounds { extend() {} }
  class Point { constructor(x, y) { this.x = x; this.y = y } }
  class MaxZoomService { getMaxZoomAtLatLng(c, cb) { (window.__yardMaxReplies = window.__yardMaxReplies || []).push(cb) } }
  class Geocoder { geocode(req, cb) { cb([{ geometry: { location: new LatLng(30.2, -84.3) } }], 'OK') } }
  const M = 111320
  const xy = (p) => { const q = ll(p); return [q.lng() * M * Math.cos((q.lat() * Math.PI) / 180), q.lat() * M] }
  window.google = { maps: { Map, Marker, OverlayView, Polygon: Poly, Polyline: Poly, LatLng, LatLngBounds: Bounds, Point, MaxZoomService, Geocoder, SymbolPath: { CIRCLE: 0 },
    geometry: { spherical: {
      computeArea(path) { const pts = path.map(xy); let a = 0; for (let i = 0; i < pts.length; i++) { const j = (i + 1) % pts.length; a += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1] } return Math.abs(a) / 2 },
      computeLength(path) { const pts = path.map(xy); let d = 0; for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return d },
    } } } }
})()`

async function mockYardMaps(page: Page) {
  await page.route('https://maps.googleapis.com/maps/api/js**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: YARD_MAPS_STUB }))
}

/** Tap the corners of a square (px) on the fake map, starting at (x, y). */
async function tapSquare(page: Page, x: number, y: number, size: number) {
  const map = page.getByTestId('yard-map')
  for (const [dx, dy] of [[0, 0], [size, 0], [size, size], [0, size]]) await map.click({ position: { x: x + dx, y: y + dy } })
}

async function drawShape(page: Page, label: string, x: number, y: number, size: number) {
  await page.getByRole('button', { name: label, exact: true }).click()
  await tapSquare(page, x, y, size)
  await page.getByRole('button', { name: 'Done', exact: true }).click()
}

const sqftOf = (text: string | null) => Number(((text ?? '').match(/([\d,]+) sq ft/) ?? [])[1]?.replace(/,/g, '') ?? NaN)

/** On phones / tablets the details (name, shapes, totals) are a sheet behind a "Totals" button; wide screens always show them. */
async function openDetails(page: Page) {
  const toggle = page.getByRole('button', { name: /^Totals/ })
  if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await page.getByTestId('yard-totals').waitFor({ state: 'visible' })
}

/** Last POST body the save route was sent (the mock answers 201). */
async function captureYardSave(page: Page) {
  const sent: unknown[] = []
  await page.route('**/api/area-measure', async (route) => {
    if (route.request().method() === 'POST') {
      sent.push(route.request().postDataJSON())
      return route.fulfill(json({ measurement: { id: 'm9' } }, 201))
    }
    return route.fulfill(json({ rows: [] }))
  })
  return sent
}

async function gutterScreenMock(page: Page) {
  await mockYardMaps(page)
  // No runs in the answer: the screen keeps the ones it drew.
  await page.route('**/api/gutter-measure', (route) => route.fulfill(json({ measurement: { id: 'g1' } }, 201)))
  await page.route('**/api/gutter-measure/quote**', (route) => route.fulfill(json({ measurement: { id: 'g1', feet: 95 }, item: { id: 'gut', name: '6 inch seamless gutter' }, draft: { withOther: null, gutterOnly: null } })))
}

const SIDING_WALLS_REPORT = {
  id: 'rep-1', updated_at: '2026-12-21T10:00:00Z', measure_kind: 'siding', status: 'draft', report_title: 'Exterior Measure Report', waste_percent: 10,
  notes: 'Field note\n[Order reference] Measured 18.3 sq · Ordered 20 sq · POs 26-0141-A=20 · 2026-12-21',
}
const sidingWall = (id: string, name: string, over: Record<string, unknown>) => ({
  id, updated_at: '2026-12-21T10:00:00Z', elevation_name: name, wall_width_ft: 0, wall_height_ft: 0, gable_width_ft: 0, gable_height_ft: 0, waste_percent: null,
  soffit_depth_ft: 0, soffit_length_ft: 0, fascia_lf: 0, gutter_lf: 0, starter_strip_lf: 0, j_channel_lf: 0, inside_corners: 0, outside_corners: 0, notes: '', openings: [], ...over,
})
const SIDING_WALLS = [
  sidingWall('w1', 'Front', { wall_width_ft: 40, wall_height_ft: 19, gable_width_ft: 20, gable_height_ft: 6, lidar_ingested_at: '2026-12-20T10:00:00Z', scan_source: 'lidar', openings: [{ id: 'o1', opening_type: 'window', label: '', quantity: 4, width_ft: 3, height_ft: 5 }] }),
  sidingWall('w2', 'Right', { wall_width_ft: 30, wall_height_ft: 9.5, lidar_ingested_at: '2026-12-20T10:00:00Z', hand_edited_at: '2026-12-21T09:00:00Z' }),
  sidingWall('w3', 'Rear', { wall_width_ft: 40, wall_height_ft: 12.34 }),
]
const sidingWallsMock = async (p: Page) => {
  await p.route('**/api/ops/jobs/job-1/measure', (route) => route.fulfill(json({ report: SIDING_WALLS_REPORT, elevations: SIDING_WALLS, photos: [] })))
}

const yardScreenMock = async (p: Page) => {
  await mockYardMaps(p)
}


const CLAIM_VIEW = {
  ready: true, version: '2026-11-11T10:00:00Z', jobId: 'job-1', stage: 'job_complete', stageLabel: 'Job complete', stageEnteredOn: '2026-11-08',
  next: { step: 'File the depreciation request', dueOn: '2026-11-10', source: 'default', state: 'overdue', overdueDays: 1 }, manualStep: null,
  settings: { nextSteps: true, packageReminderDays: 7, packageEnabled: true }, claimNumber: 'C-1001', insuranceCompany: 'Example Mutual', adjusterEmail: 'adjuster@example.test',
  mortgage: { company: 'Example Bank', status: 'received' }, meetings: [{ id: 'a1', at: '2026-12-12T16:00:00Z', localDate: '2026-12-12', localTime: '11:00 AM', status: 'scheduled', attendee: 'Dana Whitfield' }], package: { sentAt: null, sentTo: null, followUpDue: false, daysSince: 0, sending: false }, timeZone: 'America/New_York',
  money: { rows: [{ kind: 'acv', label: 'First payment', payer: 'carrier', expectedCents: 900000, invoice: null, owedCents: 900000 }, { kind: 'deductible', label: 'Deductible', payer: 'homeowner', expectedCents: 100000, invoice: null, owedCents: 100000 }], carrierOwedCents: 900000, homeownerOwedCents: 100000, deductibleCents: 100000, supplementRequestedCents: null, invoices: [] },
}
const CLAIM_PREVIEW = { to: 'adjuster@example.test', subject: 'Claim C-1001 - completion documents - 1 Main St', text: 'Hello,\n\nAttached is the completion documentation.', attachments: [{ kind: 'certificate', name: 'Certificate of completion' }, { kind: 'invoice', name: 'Invoice INV-26-0158' }], blockers: [], warnings: ['This job has no final photos, so none are attached.'], fingerprint: 'fp', alreadySentAt: null }
const claimScreenMock = async (p: Page) => {
  await p.route('**/api/ops/jobs/*/claim', (route) => route.fulfill(json({ claim: CLAIM_VIEW })))
  await p.route('**/api/ops/jobs/*/claim/package*', (route) => route.fulfill(json({ preview: CLAIM_PREVIEW })))
  await p.route('**/api/admin/insurance-claims', (route) => route.fulfill(json({ settings: { nextSteps: true, packageReminderDays: 7, portalShowClaim: false, packageEnabled: false, steps: Object.fromEntries(['contingency_signed', 'claim_filed', 'claim_approved', 'acv_received', 'job_complete', 'depreciation_filed', 'depreciation_received', 'supplements_filed', 'fully_collected'].map((k) => [k, { step: 'Next step', days: 3 }])) } })))
  await p.route('**/api/admin/customer-messages', (route) => route.fulfill(json({ settings: { claimAcvReceived: false, claimDepreciationFiled: true } })))
}

type Screen = { name: string; path: string; ready: string; mock?: (page: Page) => Promise<void>; states?: Array<{ name: string; run: (page: Page) => Promise<void> }> }

/**
 * Prize store screens: prize photos come from e2e/assets/prizes (fixtures only, never stored data), and counts are drawn at their
 * final value (reduced motion) so a screenshot never catches a number mid-count.
 */
async function prizeStoreMock(p: Page) {
  await p.emulateMedia({ reducedMotion: 'reduce' })
  await p.route('**/harness-photos/*.jpg', (route) => route.fulfill({ path: `e2e/assets/prizes/${route.request().url().split('/').pop()}`, contentType: 'image/jpeg' }))
}

/** The screens in app/dev-harness/[screen]/phone-screens.tsx: their own /api answers, long names and many rows. */
const phoneApi = async (p: Page) => {
  await p.route('**/api/**', (route) => {
    const body = PHONE_API[new URL(route.request().url()).pathname]
    return body ? route.fulfill(json(body)) : route.fallback()
  })
}
const tab = (name: string, label: string, ready: string) => ({ name, run: async (p: Page) => { await p.getByRole('tab', { name: label, exact: true }).click(); await p.waitForSelector(`${ready} >> visible=true`) } })
const PHONE_STATES: Record<string, Screen['states']> = {
  'admin-subs': [{ name: 'papers', run: async (p) => { await p.getByRole('button', { name: /^Papers for .*: 2 papers expired/ }).locator('visible=true').first().click(); await p.waitForSelector('text=A paper is good through the day it expires'); await p.getByRole('button', { name: /^Insurance/ }).click(); await p.waitForSelector('text=Upload renewal >> visible=true') } }],
  'work-order-new': [{ name: 'papers-out', run: async (p) => { await p.getByRole('radio').last().check(); await p.locator('select').filter({ hasText: 'Select sub-contractor' }).selectOption({ index: 1 }); await p.waitForSelector('text=is only good to Dec 1, 2026') } }],
  campaigns: [
    { name: 'new-campaign', run: async (p) => { await p.getByRole('button', { name: 'New Campaign' }).click(); await p.waitForSelector('text=UTM Parameters') } },
    { name: 'sources', run: async (p) => { await p.getByRole('button', { name: /^Lead Sources/ }).click(); await p.waitForSelector('text=Webhook URL >> visible=true') } },
  ],
  presets: [{ name: 'new-preset', run: async (p) => { await p.getByRole('button', { name: 'New Preset' }).click(); await p.getByText('Leads', { exact: true }).click(); await p.waitForSelector('text=Permission 0 >> visible=true') } }],
  pricing: [{ name: 'add-type', run: async (p) => { await p.getByRole('button', { name: '+ Add Type' }).click(); await p.waitForSelector('text=or set price directly') } }],
  scheduling: [{ name: 'add-type', run: async (p) => { await p.getByRole('button', { name: 'Add appointment type' }).click(); await p.waitForSelector('text=Buffer after slot') } }],
  'payroll-periods': [{ name: 'new-period', run: async (p) => { await p.getByRole('button', { name: 'New period' }).click(); await p.waitForSelector('text=Create period >> visible=true') } }],
  goals: [tab('goals-tab', 'Goals', 'text=Revenue target'), tab('forecast', 'Forecast', 'text=Conversion rates')],
}
const PHONE_SCREENS: Screen[] = ([
  ['fleet', 'text=Ford F-350'], ['builders', 'text=Bartholomew'], ['inventory', 'text=Trimmer line'], ['pricebook', 'text=Architectural'], ['pricebook-rep', 'text=Architectural'],
  ['notifications', 'text=New inspection outcome'], ['settings', 'text=Team updates'], ['sub-jobs', 'text=26-0140'], ['sub-job', 'text=Special Instructions'], ['sub-work-orders', 'text=WO-26-1000'],
  ['work-order', 'text=Put On Hold'], ['work-order-new', 'text=Create Work Order'], ['project', 'text=Collection Progress'], ['payroll-periods', 'text=Week of October'], ['commissions-team', 'text=Bartholomew'], ['financing', 'text=Dealer fee (internal)'],
  ['admin-subs', '.look-stat:has-text("Total Subs") >> text="20"'], ['admin-crews', 'text=10 crews'], ['admin-teams', 'text=Team 0'], ['admin-regions', 'text=Region 0'], ['admin-roles', 'text=Role 0'], ['money-access', 'text=Company financials'],
  ['comp-plans', 'text=Senior closer with a long plan name'], ['reviews', 'text=26-0210'], ['dashboard-settings', 'text=Weekly goals'], ['setter-ramp', 'text=Enroll Rep'],
  ['goals', 'text=By channel'], ['payroll-statements', 'text=Projected breakdown'], ['payroll-hours', 'text=Save All'], ['accountability', 'text=Behind pace mid-week'], ['campaigns', 'text=Spring roof replacement'], ['presets', 'text=Preset 0'], ['pricing', 'text=Service Types & Prices'], ['scheduling', 'text=Round-robin queues'],
] as const).map(([name, ready]) => ({ name: `phone-${name}`, path: `/dev-harness/phone-${name}`, ready: `${ready} >> visible=true`, mock: phoneApi, states: PHONE_STATES[name] }))

const SCREENS: Screen[] = [
  ...PHONE_SCREENS,
  { name: 'whats-new', path: '/dev-harness/whats-new', ready: 'text=From your company',
    states: [
      { name: 'older', run: async (p) => { await p.getByRole('link', { name: 'Show older' }).click(); await p.waitForURL(/dev-harness\/whats-new\?older=1/); await p.getByRole('heading', { name: 'December 2026' }).waitFor() } },
      { name: 'features', run: async (p) => { await p.getByRole('link', { name: 'New features' }).click(); await p.waitForURL(/dev-harness\/whats-new\?show=features/); await p.goBack(); await p.waitForURL((u) => !u.search.includes('show=')); await p.waitForSelector('text=From your company') } },
    ] },
  { name: 'whats-new-signin', path: '/dev-harness/whats-new?from=signin', ready: 'text=Go to Today' },
  { name: 'builders', path: '/dev-harness/builders', ready: 'text=Pafford Construction >> visible=true' },
  { name: 'builders-closer', path: '/dev-harness/builders-closer', ready: 'text=Pafford Construction >> visible=true' },
  { name: 'force-paid-dialog', path: '/dev-harness/force-paid', ready: 'textarea, input' },
  { name: 'sale-credit-confirm', path: '/dev-harness/sale-credit', ready: 'text=Send Agreement',
    states: [{ name: 'credit-step', run: async (p) => {
      // installation agreements need the roof color the customer initials (Nathan, 2026-11-12)
      const color = p.getByPlaceholder(/Granite Black/)
      if (await color.isVisible().catch(() => false)) await color.fill('IKO Dynasty — Granite Black')
      for (let i = 0; i < 3; i++) {
        if (await p.getByText('Sale credit', { exact: true }).first().isVisible().catch(() => false)) break
        await p.getByRole('button', { name: 'Next' }).click()
        await p.waitForTimeout(250)
      }
      await p.waitForSelector('text=Sale credit')
    } }] },
  { name: 'contract-upload', path: '/dev-harness/contract-upload', ready: 'text=Upload and create job',
    states: [
      { name: 'no-file', run: async (p) => {
        await p.getByRole('button', { name: 'Upload and create job' }).click()
        await p.waitForSelector('text=Choose the signed contract first.')
      } },
    ] },
  // A signed contract already on the deal: only its answers are missing.
  { name: 'contract-waiting', path: '/dev-harness/contract-waiting', ready: 'text=Create the job',
    states: [
      { name: 'asks-for-tax', run: async (p) => {
        await p.route('**/api/opportunities/*/contract', (r) => r.fulfill({ status: 400, json: { code: 'tax_needed', kept: true, suggestedTax: 686.92, error: 'Does this price include sales tax? Choose No, or type how much tax is in it.' } }))
        await p.getByLabel('Contract price').fill('10500')
        await p.getByRole('button', { name: 'Create the job' }).click()
        await p.getByRole('radio', { name: 'Yes' }).check()
        if ((await p.getByLabel('Sales tax in the price').inputValue()) !== '686.92') throw new Error('The suggested tax must be filled in')
      } },
      { name: 'office-has-to-finish', run: async (p) => {
        await p.route('**/api/opportunities/*/contract', (r) => r.fulfill({ status: 409, json: { code: 'office_price', kept: true, error: 'The contract is saved on this deal. The price is not the quote’s total, so an admin, owner or office person needs to enter it to finish the sale.' } }))
        await p.getByRole('button', { name: 'Create the job' }).click()
        await p.waitForSelector('text=an admin, owner or office person needs')
      } },
      { name: 'finish-the-job', run: async (p) => {
        await p.route('**/api/opportunities/*/contract', (r) => r.fulfill({ status: 503, json: { code: 'not_finished', error: 'The contract is saved, but the job is not ready yet. Wait two minutes and try again.' } }))
        await p.getByRole('button', { name: 'Create the job' }).click()
        await p.waitForSelector('text=its job was not created yet')
      } },
    ] },
  { name: 'contract-files', path: '/dev-harness/contract-files', ready: 'text=Add file',
    states: [{ name: 'correct', run: async (p) => {
      await p.getByRole('button', { name: 'Correct the price or file' }).click()
      await p.getByRole('button', { name: 'Save the correction' }).click()
      await p.waitForSelector('text=Say why this is being corrected.')
    } }] },
  { name: 'finish-setup', path: '/dev-harness/finish-setup', ready: 'text=Get set up' },
  // Settings -> Users: phones get stacked cards, desktop gets a table that must fit its card (no clipped actions).
  { name: 'admin-users', path: '/dev-harness/admin-users', ready: 'text=Long Name Teammate',
    mock: async (p) => {
      const u = (id: string, name: string, email: string, extra: object = {}) => ({ id, full_name: name, email, role: 'sales_rep', active: true, custom_role: null, manager: { full_name: 'Morgan Reyes', email: 'morgan@example.com' }, team: { name: 'Fl Team' }, region: { name: 'Charlotte' }, dashboard_view: 'sales', ...extra })
      await p.route('**/api/admin/users', (route) => route.fulfill(json({ users: [u('u1', 'Long Name Teammate', 'a.very.long.email.address.for.testing@arxroofingandexteriors.example.com'), u('u2', 'Alex Setter', 'alex@example.com', { active: false, team: null, region: null, manager: null })], teams: [], regions: [], customRoles: [], permissions: [], permissionPresets: [], categories: [], canLimitCategories: false })))
    },
    states: [
      { name: 'search', run: async (p) => { await p.getByRole('searchbox').fill('alex@'); await p.getByText('1 of 2 users', { exact: true }).waitFor() } },
      { name: 'clear-returns-to-org', run: async (p) => {
        const org = p.getByRole('button', { name: 'Org chart', exact: true })
        const box = p.getByRole('searchbox')
        await org.click()
        for (const clear of [() => p.getByRole('button', { name: 'Clear search', exact: true }).click(), () => box.press('Escape')]) {
          await box.fill('alex')
          await p.getByText('Showing matches as a list.').waitFor()
          if (await org.getAttribute('aria-pressed') !== 'false') throw new Error('List must be the selected view while searching')
          const x = await p.getByRole('button', { name: 'Clear search', exact: true }).boundingBox()
          if (!x || x.width < 44 || x.height < 44) throw new Error(`clear button must be 44px, got ${x?.width}x${x?.height}`)
          await clear()
          await p.getByText('Showing matches as a list.').waitFor({ state: 'detached' })
          if (await box.inputValue() !== '') throw new Error('the search must be empty')
          if (!await box.evaluate((el) => el === document.activeElement)) throw new Error('focus must stay in the search box')
          if (await org.getAttribute('aria-pressed') !== 'true') throw new Error('clearing the search must return to Org')
        }
        await box.fill('alex')
        await org.click()
        if (await box.inputValue() !== '' || await org.getAttribute('aria-pressed') !== 'true') throw new Error('Org clears the search and opens Org')
      } },
      { name: 'no-match', run: async (p) => { await p.getByRole('searchbox').fill('zzzz'); await p.waitForSelector('text=No users match'); await p.getByRole('button', { name: 'Clear search & filters' }).click(); await p.getByText('2 users', { exact: true }).waitFor() } },
      ] },
  // Print tasks: a dropdown change applies at once (no Show button), and the address, title and rows follow it.
  { name: 'print-tasks', path: '/dev-harness/print-tasks?who=all', ready: 'text=Tasks — Everyone',
    states: [
      { name: 'one-person', run: async (p) => { await p.getByRole('button', { name: 'Show' }).waitFor({ state: 'detached' }); await p.getByLabel('Whose').selectOption('p-sam'); await p.waitForSelector('text=Tasks — Sam Rivera · All open'); if (!p.url().includes('who=p-sam')) throw new Error('the filter must be in the address'); if (await p.getByText('Order drip edge').count()) throw new Error("another person's task is still listed") } },
    ] },
  { name: 'needs-you', path: '/dev-harness/needs-you', ready: 'text=Needs you' },
  // Directory: compact rows with one Call button, one row of chips, and the profile panel (whole screen on a phone).
  { name: 'team-page', path: '/dev-harness/team-page', ready: 'text=Amelia Duren',
    mock: async (p) => { await p.route('**/api/team/profile**', (route) => route.fulfill(json(harnessProfile(new URL(route.request().url()).searchParams.get('id') ?? '')))) },
    states: [
      // Status readable on the card without opening anything; counts on top; one Call button.
      { name: 'staff-cards', run: async (p) => { await p.getByText('On job · Golden Lot 18 · since 7:00 AM').waitFor(); await p.getByText('Crew’s next job: 1:00 PM · Job 26-0040', { exact: false }).waitFor(); await p.getByRole('link', { name: 'Call Amelia Duren' }).waitFor() } },
      // A search finds anyone: a supplier typed on the Staff view shows under Contacts.
      { name: 'search', run: async (p) => { await p.getByRole('searchbox').fill('704-555-0104'); await p.getByRole('link', { name: 'Call ABC Supply' }).waitFor() } },
      { name: 'no-match', run: async (p) => { await p.getByRole('searchbox').fill('zzzz'); await p.waitForSelector('text=No match') } },
      { name: 'contacts', run: async (p) => { await p.getByRole('searchbox').fill(''); await p.getByRole('button', { name: /^Contacts \d+$/ }).click(); await p.getByRole('heading', { name: 'Suppliers' }).waitFor(); if (await p.locator('[data-status]').count()) throw new Error('contacts have no status') } },
      { name: 'ask-for-number', run: async (p) => { await p.getByRole('button', { name: /^Contacts \d+$/ }).click(); await p.getByRole('button', { name: 'Ask Amelia Duren for the number', exact: true }).click(); await p.waitForSelector('[role=dialog] >> h2:text("Amelia Duren")'); await p.locator('[role=dialog]').getByRole('button', { name: 'Close' }).click(); await p.locator('[role=dialog]').waitFor({ state: 'detached' }) } },
      { name: 'profile', run: async (p) => { await p.getByRole('button', { name: /^Staff \d+$/ }).click(); await p.getByRole('button', { name: /Amelia Duren Sales Rep/ }).click(); await p.getByRole('button', { name: 'See all 7 deals' }).click(); await p.waitForSelector('[role=dialog] >> text=Frank Ruiz'); if (!p.url().includes('open=staff')) throw new Error('the panel must be in the address') } },
    ] },
  { name: 'team-page-field', path: '/dev-harness/team-page-field', ready: 'text=Amelia Duren',
    mock: async (p) => { await p.route('**/api/team/profile**', (route) => route.fulfill(json(harnessProfile(new URL(route.request().url()).searchParams.get('id') ?? '', 'field')))) },
    states: [
      { name: 'no-hours', run: async (p) => { if (await p.getByText(/ this week$|Lyerly|Job 26-0040/).count()) throw new Error('a field role sees no hours, job names or addresses'); await p.getByRole('button', { name: /Amelia Duren Sales Rep/ }).click(); await p.waitForSelector('[role=dialog] >> text=Today'); if (await p.getByText(/36\.0 h|Hours clocked|Open deals/).count()) throw new Error('a field role sees no hours or deals') } },
    ] },
  { name: 'checkups', path: '/dev-harness/checkups', ready: 'text=6-month inspection',
    states: [
      { name: 'result-sheet', run: async (p) => { await p.getByRole('button', { name: 'Record result' }).first().click(); await p.waitForSelector('text=How did the roof look?') } },
      { name: 'contact-sheet', run: async (p) => { await p.locator('li[data-fix]').getByRole('button', { name: 'More', exact: true }).first().click(); await p.getByRole('button', { name: '+ Log contact' }).first().click(); await p.waitForSelector('text=How did it go?') } },
      // Booking: Schedule opens date + window + person (company time zone); a booked visit shows its time, "Not on calendar", Reschedule, Cancel.
      { name: 'schedule-sheet', run: async (p) => { await p.locator('li[data-fix]').getByRole('button', { name: 'More', exact: true }).first().click(); await p.getByRole('button', { name: 'Schedule', exact: true }).first().click(); await p.waitForSelector('[role=dialog] >> text=Schedule the visit'); await p.waitForSelector('[role=dialog] >> text=Times are Eastern Time'); await p.waitForSelector('[role=dialog] >> text=Who does it') } },
      { name: 'booked-not-on-calendar', run: async (p) => { await p.waitForSelector('text=Not on calendar'); await p.waitForSelector('text=9:00 AM – 11:00 AM'); await p.locator('li[data-fix]').getByRole('button', { name: 'More', exact: true }).nth(2).click(); await p.getByRole('button', { name: 'Reschedule' }).waitFor(); await p.getByRole('button', { name: 'Add to calendar' }).waitFor() } },
      { name: 'reschedule-sheet', run: async (p) => { await p.locator('li[data-fix]').getByRole('button', { name: 'More', exact: true }).nth(2).click(); await p.getByRole('button', { name: 'Reschedule' }).click(); await p.waitForSelector('[role=dialog] >> text=Reschedule the visit') } },
      { name: 'cancel-visit-sheet', run: async (p) => { await p.locator('li[data-fix]').getByRole('button', { name: 'More', exact: true }).nth(2).click(); await p.getByRole('button', { name: 'Cancel visit' }).first().click(); await p.waitForSelector('[role=dialog] >> text=Cancel this visit?') } },
    ] },
  { name: 'lots-card', path: '/dev-harness/lots', ready: 'text=Oak Ridge · 3 lots',
    states: [
      { name: 'show-lots', run: async (p) => { await p.getByRole('button', { name: 'Show lots' }).click(); await p.waitForSelector('text=Lot 2 · Oak Ridge') } },
      // One row: the title is a link to the board, the chevron is its own 44px button, Send is its own 44px link; no sideways scroll.
      { name: 'development-row', run: async (p) => {
        const link = p.getByTestId('development-board-link')
        const lb = await link.boundingBox()
        if (!lb || lb.height < 56) throw new Error(`development row link is ${lb?.height}px tall`)
        if (!(await link.getAttribute('href'))?.startsWith('/ops/developments?customer=')) throw new Error('row link must open the board')
        const cb = await p.getByRole('button', { name: 'Show lots' }).boundingBox()
        if (!cb || cb.width < 44 || cb.height < 44) throw new Error(`chevron is ${cb?.width}x${cb?.height}`)
        const sb = await p.getByTestId('send-agreement').boundingBox()
        if (!sb || sb.height < 44) throw new Error(`Send link is ${sb?.height}px tall`)
        const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        if (over > 0) throw new Error(`the page scrolls sideways by ${over}px`)
        if ((await p.getByRole('button', { name: '+ Add property' }).count()) !== 0) throw new Error('a builder has no + Add property')
      } },
      { name: 'add-lots-sheet', run: async (p) => { await p.getByRole('button', { name: 'Add lots' }).click(); await p.waitForSelector('[role=dialog] >> text=A builder’s lots in one development') } },
      { name: 'add-lots-paste', run: async (p) => { await p.getByRole('button', { name: 'Add lots' }).click(); await p.getByLabel('Lots', { exact: true }).fill('1, 120 Oak Ridge Dr\n2\n3'); await p.waitForSelector('text=3 lots ready') } },
    ] },
  { name: 'lots-link', path: '/dev-harness/lots-link', ready: 'text=Add lots',
    mock: async (p) => {
      await p.route(/\/api\/customers\/[^/]+\/lots$/, (route) => route.fulfill(json({ added: 2, existed: 0, jobsCreated: 0, jobsSkipped: 0, failed: [] })))
      await p.route(/\/api\/customers\/[^/]+\/properties\?all=1/, (route) => route.fulfill(json({ properties: [HARNESS_PROPERTIES[1], { ...HARNESS_PROPERTIES[1], id: 'lot-a', community: 'Oak Ridge', lot: '1', address_text: 'Lot 1, Oak Ridge' }, { ...HARNESS_PROPERTIES[1], id: 'lot-b', community: 'Oak Ridge', lot: '2', address_text: 'Lot 2, Oak Ridge' }] })))
    },
    states: [
      // The sheet closes when the lots are saved (it used to remount and reset), and the list refreshes.
      { name: 'add-lots-closes', run: async (p) => {
        await p.getByRole('button', { name: 'Add lots' }).click()
        await p.getByLabel('Development *').selectOption({ index: 1 })
        await p.getByLabel('Lots', { exact: true }).fill('1\n2')
        await p.getByRole('button', { name: /^Add 2 lots/ }).click()
        await p.waitForSelector('text=Oak Ridge · 2 lots')
        if ((await p.locator('[role=dialog]').count()) !== 0) throw new Error('the Add lots sheet is still open')
      } },
    ] },
  { name: 'customer-file-builder', path: '/dev-harness/customer-file-builder', ready: 'text=Add this builder’s lots to get started.',
    states: [
      // The header's main button is Add lots (no homeowner next step); it opens the sheet.
      { name: 'header-add-lots', run: async (p) => {
        if ((await p.getByText('Mark done').count()) !== 0) throw new Error('a builder must not see the homeowner next step')
        if ((await p.locator('ol[aria-label=Progress]').count()) !== 0) throw new Error('a builder must not see the homeowner stepper')
        await p.getByTestId('builder-add-lots').click()
        await p.waitForSelector('[role=dialog] >> text=A builder’s lots in one development')
      } },
      // The Developments card has Add lots as a real 44px button, not a text link.
      { name: 'card-add-lots-button', run: async (p) => {
        const b = p.locator('#properties').getByRole('button', { name: 'Add lots' })
        if ((await b.count()) !== 0) throw new Error('the page header has Add lots: the card must not show a second one')
      } },
      { name: 'one-add-lots', run: async (p) => {
        if ((await p.getByRole('button', { name: 'Add lots' }).count()) !== 1) throw new Error('Add lots must show exactly once')
      } },
    ] },
  { name: 'customer-file-builder-phone', path: '/dev-harness/customer-file-builder-phone', ready: 'text=3 lots in 1 development',
    states: [
      // Notes + Add lots share ONE row of the bottom bar (no wrapping, no sideways scroll) at the smallest phone width; Add lots shows once.
      { name: 'bar-one-row-no-overflow', run: async (p) => {
        const bar = p.getByTestId('page-bottom-bar')
        const boxes = await Promise.all([bar.getByRole('button', { name: 'Notes' }), bar.getByTestId('builder-add-lots')].map((l) => l.boundingBox()))
        if (boxes.some((b) => !b)) throw new Error('Notes and Add lots must both be in the bar')
        const [n, a] = boxes as Array<{ x: number; y: number; width: number; height: number }>
        if (Math.abs(n.y - a.y) > 4) throw new Error('the bar buttons wrapped onto more than one row')
        if (n.height > 56 || a.height > 56) throw new Error('a bar button wrapped its label')
        const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        if (over > 0) throw new Error(`the page scrolls sideways by ${over}px`)
        if ((await p.getByRole('button', { name: 'Add lots' }).count()) !== 1) throw new Error('Add lots must show exactly once')
        if ((await p.getByTestId('builder-send-agreement').count()) !== 0) throw new Error('no header Send agreement: it is per development')
      } },
    ] },
  { name: 'customer-file-builder-measure', path: '/dev-harness/customer-file-builder-measure', ready: 'text=13 lots in 1 development',
    states: [
      // 13 lots: one Measure per expanded lot, never a list of 13 yard links; the card header holds the one Add lots.
      { name: 'one-measure-per-lot', run: async (p) => {
        if ((await p.getByRole('link', { name: /^Measure / }).count()) !== 0) throw new Error('no list of "Measure <address>" links')
        await p.getByRole('button', { name: 'Show lots' }).click()
        await p.waitForSelector('[data-testid=lot-measure]')
        if ((await p.getByTestId('lot-measure').count()) !== 13) throw new Error('one Measure link per lot')
        const box = await p.getByTestId('lot-measure').first().boundingBox()
        if (!box || box.height < 44) throw new Error('Measure must be 44px tall')
        if ((await p.getByRole('button', { name: 'Add lots' }).count()) !== 1) throw new Error('Add lots must show exactly once')
        const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        if (over > 0) throw new Error(`the page scrolls sideways by ${over}px`)
      } },
    ] },
  { name: 'development-board', path: '/dev-harness/development-board', ready: 'text=Maple Homes',
    states: [{ name: 'cards', run: async (p) => { await p.waitForSelector('[data-testid=development-card]'); await p.waitForSelector('text=0 / 2 lots done'); await p.waitForSelector('[data-testid=chip-po]') } },
      { name: 'needs-next-filter', run: async (p) => { await p.getByLabel('Needs next').selectOption('sod'); await p.waitForSelector('text=Oak Ridge'); if ((await p.locator('[data-testid=development-card]').count()) !== 1) throw new Error('needs-next should leave one development') } }] },
  { name: 'development-detail', path: '/dev-harness/development-board-detail', ready: 'text=Oak Ridge',
    states: [{ name: 'grid-only-used-trades', run: async (p) => { await p.waitForSelector('[data-testid=lot-grid]', { state: 'attached' }); if ((await p.locator('[data-testid=lot-grid] th', { hasText: 'Irrigation' }).count()) !== 0) throw new Error('unused trade column shown') } },
      { name: 'po-modal', run: async (p) => { await p.getByTestId('bulk-po').click(); await p.waitForSelector('[role=dialog] [data-testid=po-input]') } }] },
  { name: 'development-board-13', path: '/dev-harness/development-board-13', ready: 'text=D.R. Horton',
    states: [{ name: 'landing-and-progress', run: async (p) => {
      await p.waitForSelector('[data-testid=landing]')
      if ((await p.getByTestId('active-lots').innerText()) !== '13 lots in 1 development') throw new Error('active count must match the builder file line')
      // one slim row of chips, no lists: ready = lots 3, 6, 12; today = 1 lot
      if ((await p.getByTestId('landing-item').count()) !== 0) throw new Error('no landing lists on the board any more')
      const labels = await p.locator('[data-testid=landing] button').allInnerTexts()
      if (labels.join('|') !== '3 ready to schedule|1 stuck|1 today|2 to invoice') throw new Error(`chips: ${labels.join('|')}`)
      for (const b of await p.locator('[data-testid=landing] button').all()) {
        const box = await b.boundingBox()
        if (!box || box.height < 44) throw new Error(`chip is ${box?.height}px tall`)
      }
      // the board is above the fold: the development card sits below the search and chips, and the first card starts in the first screen
      const card = await p.getByTestId('development-card').first().boundingBox()
      if (!card || card.y > 900) throw new Error(`first development starts ${card?.y}px down`)
      await p.getByTestId('chip-ready').click()
      await p.waitForSelector('[data-testid=chip-lots]')
      if (!(await p.getByTestId('chip-lots').first().innerText()).startsWith('3 of 13 lots')) throw new Error('ready chip should mark 3 of 13 lots')
      await p.getByTestId('chip-ready').click()
      if ((await p.getByTestId('chip-lots').count()) !== 0) throw new Error('second tap clears the chip')
      await p.waitForSelector('[data-testid=progress-text]')
      const t = await p.getByTestId('progress-text').innerText()
      if (!t.includes('mowing until sold') || !t.includes('4 not started')) throw new Error(`progress text: ${t}`)
      const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      if (over > 0) throw new Error(`the page scrolls sideways by ${over}px`)
      if ((await p.locator('text=/\\$\\d/').count()) !== 0) throw new Error('no dollars without reports:financials')
    } }] },
  { name: 'development-board-13-detail', path: '/dev-harness/development-board-13-detail', ready: 'text=Legacy Oaks',
    states: [{ name: 'lot-cards-on-phone', run: async (p) => {
      await p.waitForSelector('[data-testid=lot-card]')
      if ((await p.getByTestId('lot-card').count()) !== 13) throw new Error('one card per lot')
      if ((await p.getByTestId('lot-card').filter({ hasText: 'Mowing until sold' }).count()) !== 1) throw new Error('lot 9 shows Mowing until sold')
      const open = await p.getByTestId('lot-open').first().boundingBox()
      if (!open || open.height < 44) throw new Error('Open the job must be 44px tall')
      const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      if (over > 0) throw new Error(`the page scrolls sideways by ${over}px`)
      if (await p.getByTestId('lot-grid').isVisible()) throw new Error('the wide table must not show on a phone')
      // D.R. Horton does not require a PO (default off): lot 3 has a job and no PO, and still no "PO needed" anywhere.
      if ((await p.getByTestId('po-needed').count()) !== 0 || (await p.getByTestId('chip-po').count()) !== 0) throw new Error('no PO warnings when the builder does not require a PO')
      // ...but the bulk door to add a PO stays, neutral (not amber), for people who may set POs.
      const bulk = p.getByTestId('bulk-po')
      if ((await bulk.innerText()).trim() !== 'Add PO #' || (await bulk.getAttribute('data-tone')) !== 'neutral') throw new Error('the neutral Add PO # button must show')
      const bb = await bulk.boundingBox()
      if (!bb || bb.height < 44) throw new Error(`Add PO # is ${bb?.height}px tall`)
      await bulk.click()
      await p.waitForSelector('[role=dialog] [data-testid=po-input]')
      // The lot list: every blank lot is a 44px row, ticked; unticking all disables Set PO; only ticked ids are posted.
      let poBody: { jobIds?: string[]; po?: string } | null = null
      await p.route('**/api/ops/developments/po', (route) => {
        poBody = route.request().postDataJSON()
        return route.fulfill(json({ updated: (poBody?.jobIds ?? []).length, skipped: 0 }))
      })
      const poRows = await p.getByTestId('po-lot').all()
      if (poRows.length === 0) throw new Error('the PO dialog lists no lots')
      for (const row of poRows) {
        const rb = await row.boundingBox()
        if (!rb || rb.height < 44) throw new Error(`a PO lot row is ${rb?.height}px tall`)
      }
      await p.getByTestId('po-input').fill('PO-1')
      await p.getByTestId('po-toggle-all').click()
      if (!(await p.getByRole('button', { name: /^Set PO/ }).isDisabled())) throw new Error('Set PO must be off with no lot ticked')
      await p.getByTestId('po-lot').first().click()
      await p.getByRole('button', { name: /^Set PO/ }).click()
      await p.waitForSelector('[data-testid=po-saved]')
      const sentIds = (poBody as { jobIds?: string[] } | null)?.jobIds ?? []
      if (sentIds.length !== 1 || (poBody as { po?: string } | null)?.po !== 'PO-1') throw new Error(`PO sent ${JSON.stringify(poBody)}`)
      await p.keyboard.press('Escape')
    } },
      // Make jobs: every Not started lot with no job is ticked (lots 1, 2, 13), pick a work type, confirm, see the result.
      { name: 'make-jobs-sheet', run: async (p) => {
        let body: { propertyIds?: string[]; trades?: string[] } | null = null
        await p.route('**/api/ops/developments/jobs', (route) => {
          body = route.request().postDataJSON()
          return route.fulfill(json({ made: (body?.propertyIds ?? []).map((id) => ({ propertyId: id, lot: id, jobId: `j-${id}` })), skipped: [], failed: [] }))
        })
        const open = p.getByTestId('make-jobs')
        const ob = await open.boundingBox()
        if (!ob || ob.height < 44) throw new Error(`Make jobs is ${ob?.height}px tall`)
        await open.click()
        await p.waitForSelector('[role=dialog] >> text=Lots (3 of 3)')
        for (const row of await p.getByTestId('make-jobs-lot').all()) {
          const b = await row.boundingBox()
          if (!b || b.height < 44) throw new Error(`a lot row is ${b?.height}px tall`)
        }
        await p.waitForSelector('[data-testid=make-jobs-has-job]')
        await p.getByTestId('make-jobs-type').filter({ hasText: 'Sod and irrigation' }).click()
        await p.getByRole('button', { name: 'Next' }).click()
        await p.waitForSelector('[data-testid=make-jobs-confirm] >> text=Make 3 jobs')
        const navigations: string[] = []
        p.on('framenavigated', (f) => { if (f === p.mainFrame()) navigations.push(f.url()) })
        const pageErrors: string[] = []
        p.on('pageerror', (e) => pageErrors.push(e.message))
        await p.getByTestId('make-jobs-go').click()
        // Say what the screen shows when the result does not come (CI only failed here, with no trace): the sheet's text, what was sent, reloads, page errors.
        const result = p.getByTestId('make-jobs-result')
        try {
          await result.waitFor({ timeout: 20_000 })
        } catch {
          throw new Error(`no result: dialogs=${JSON.stringify(await p.locator('[role=dialog]').allInnerTexts())} sent=${JSON.stringify(body)} navigations=${JSON.stringify(navigations)} pageErrors=${JSON.stringify(pageErrors)}`)
        }
        const said = (await result.innerText()).trim()
        if (!said.startsWith('3 jobs made.')) throw new Error(`result says "${said}"; sent=${JSON.stringify(body)}`)
        // The board refreshes when the sheet closes (a refresh can remount the board and throw the result away).
        await p.getByTestId('make-jobs-done').click()
        await p.waitForSelector('[role=dialog]', { state: 'detached' })
        if (JSON.stringify(body) !== JSON.stringify({ customerId: 'c1', development: 'Legacy Oaks', propertyIds: ['p1', 'p2', 'p13'], trades: ['sod'] })) throw new Error(`sent ${JSON.stringify(body)}`)
        const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        if (over > 0) throw new Error(`the page scrolls sideways by ${over}px`)
      } },
      // Tap a lot's Schedule button: the existing schedule modal, loaded fresh from the job's crews, saved through the one assign route.
      { name: 'tap-to-schedule', run: async (p) => {
        let assigned: Record<string, unknown> | null = null
        await p.route('**/api/ops/jobs/j4/trades', (route) => route.fulfill(json({ canEdit: true, orgTrades: [{ slug: 'grading', label: 'Final grade and cleanup', active: true }], trades: [{ id: 'c4', trade: 'grading', status: 'scheduled', scheduled_date: '2026-12-18', scheduled_time_start: null, install_days: 1, sub: null }] })))
        await p.route('**/api/ops/scheduling-assignees', (route) => route.fulfill(json({ subs: [{ id: 's1', company_name: 'Green Crew', services: ['Final grade and cleanup'] }] })))
        await p.route('**/api/ops/install-schedule/assign', (route) => {
          assigned = route.request().postDataJSON()
          return route.fulfill(json({ ok: true }))
        })
        const btn = p.getByTestId('lot-card').filter({ hasText: 'Lot 4' }).getByTestId('lot-schedule')
        const bb = await btn.boundingBox()
        if (!bb || bb.height < 44) throw new Error(`Schedule is ${bb?.height}px tall`)
        await btn.click()
        await p.waitForSelector('[role=dialog] >> text=Change Final grade and cleanup')
        await p.getByText('Green Crew').click()
        await p.getByRole('button', { name: 'Save' }).click()
        await p.waitForSelector('[role=dialog]', { state: 'detached' })
        if (!assigned || (assigned as { workOrderId?: string }).workOrderId !== 'c4' || (assigned as { subId?: string }).subId !== 's1' || (assigned as { from?: string }).from !== 'development_board') throw new Error(`assign sent ${JSON.stringify(assigned)}`)
      } }] },
  // Not an owner, admin or operations: the board shows stages, but no Make jobs and no tap-to-schedule (cells link to the job).
  { name: 'development-board-13-detail-office', path: '/dev-harness/development-board-13-detail-office', ready: 'text=Legacy Oaks',
    states: [{ name: 'no-actions', run: async (p) => {
      await p.waitForSelector('[data-testid=lot-card]')
      for (const id of ['make-jobs', 'lot-schedule', 'cell-schedule']) if ((await p.getByTestId(id).count()) !== 0) throw new Error(`${id} must not show`)
      if ((await p.getByTestId('lot-open').count()) === 0) throw new Error('lots still open their job')
    } }] },
  { name: 'lot-job-card', path: '/dev-harness/lot-job', ready: 'text=Covered by development agreement (signed Nov 30)',
    states: [{ name: 'add-work', run: async (p) => { await p.getByTestId('lot-add-work').click(); await p.waitForSelector('[data-testid=lot-add-form]'); await p.waitForSelector('text=Work to bill: $112.50') } },
      { name: 'price-breaks-and-small-order', run: async (p) => { await p.getByTestId('lot-add-work').click(); await p.getByLabel('Item').selectOption('i1'); await p.getByLabel('Quantity').fill('3'); await p.waitForSelector('[data-testid=lot-breaks-hint]'); await p.waitForSelector('[data-testid=lot-small-order-hint]') } }] },
  { name: 'item-pricing-rules-editor', path: '/dev-harness/item-pricing-rules', ready: '[data-testid=item-pricing-rules]' },
  { name: 'item-pricing-rules-office-editor', path: '/dev-harness/item-pricing-rules-office', ready: '[data-testid=item-pricing-rules]' },
  { name: 'pay-banners', path: '/dev-harness/pay-banners', ready: 'text=Mark' },
  { name: 'settings-section', path: '/dev-harness/settings-section', ready: 'text=Quotes & signing',
    states: [{ name: 'back-link-and-card', run: async (p) => {
      // a Settings topic page: "← Settings" 44px tall above the title, card loads inside the same column
      const back = await p.getByTestId('settings-back-link').boundingBox()
      const title = await p.getByRole('heading', { level: 1 }).boundingBox()
      if (!back || back.height < 44) throw new Error(`settings back link under 44px: ${back?.height}`)
      if (!title || back.y + back.height > title.y + 1) throw new Error('settings back link is not above the title')
    } }] },
  { name: 'suppliers-admin', path: '/dev-harness/suppliers-admin', ready: 'text=Suppliers',
    states: [
      { name: 'back-link', run: async (p) => {
        // every Settings sub-page opens with "← Settings": 44px tall, above the title
        const back = await p.getByTestId('settings-back-link').boundingBox()
        const title = await p.getByRole('heading', { level: 1 }).boundingBox()
        if (!back || back.height < 44) throw new Error(`settings back link under 44px: ${back?.height}`)
        if (!title || back.y + back.height > title.y + 1) throw new Error('settings back link is not above the title')
      } },
      { name: 'edit', run: async (p) => { await p.getByRole('button', { name: /Edit ABC Supply/ }).click(); await p.waitForSelector('text=Edit vendor') } },
    ] },
  { name: 'announcement-banner', path: '/dev-harness/announcement-banner', ready: 'text=See what',
    states: [{ name: 'size', run: async (p) => {
      const box = await p.getByRole('region', { name: "What's new" }).boundingBox()
      const main = await p.getByRole('button', { name: 'Page main action' }).boundingBox()
      const vp = p.viewportSize()!
      // banner text clamps to two lines on phones (~44-70px tall) and never covers the page's main action
      if (!box || box.height > 96) throw new Error(`banner too tall on a phone: ${box?.height}px`)
      if (box.width > vp.width) throw new Error('banner wider than the screen')
      if (!main || main.y < box.y + box.height - 1) throw new Error('banner overlaps the page main action')
    } }] },
  { name: 'email-blasts', path: '/dev-harness/email-blasts', ready: 'text=Owner Morning Update', mock: async (p) => {
    const users = [
      { id: 'u-nathan', full_name: 'Nathan Hall', email: 'nathan@example.test', role: 'admin', active: true },
      { id: 'u-andrew', full_name: 'Andrew Waltz', email: 'andrew@example.test', role: 'admin', active: true },
    ]
    const blast = (enabled: boolean) => ({ enabled, role_targets: [], user_targets: ['u-nathan', 'u-andrew'] })
    await p.route('**/api/admin/email-blasts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      definitions: [{ id: 'morning_update', title: 'Owner Morning Update', description: 'Daily email.' }],
      roleOptions: [{ role: 'owner', label: 'Owner' }, { role: 'admin', label: 'Admin' }],
      settings: { sale: blast(false), job_payment: blast(false), setter_field_update: blast(false), morning_update: { ...blast(true), user_focus: { 'u-andrew': 'crews' } } },
      users,
    }) }))
  } },
  { name: 'announcements-admin', path: '/dev-harness/announcements-admin', ready: 'text=Announcements',
    states: [{ name: 'edit', run: async (p) => { await p.getByRole('button', { name: 'Edit' }).click(); await p.waitForSelector('text=Edit announcement') } }] },
  { name: 'job-payments-undo', path: '/dev-harness/job-payments', ready: 'text=Undo payment',
    states: [{ name: 'undo-sheet', run: async (p) => { await p.getByRole('button', { name: 'Undo payment' }).first().click(); await p.waitForSelector('#undo-reason') } }] },
  { name: 'add-payment-pick-invoice', path: '/dev-harness/job-payments', ready: 'text=+ Add Payment',
    mock: async (p) => {
      const inv = (id: string, what: string, openCents: number, payer: string, stepType: string | null = null) => ({ stepType, id, number: `INV-26-26-0051-00${id}`, kind: 'standard', what, dueAt: `2026-12-1${id}`, openCents, payer })
      await p.route('**/api/ops/jobs/*/payments', (route) => route.fulfill(json({
        payments: [], collected_cents: 0, collected_dollars: 0, sale_amount_cents: 51200000, sale_amount_dollars: 512000, remaining_cents: 51200000, remaining_dollars: 512000, payment_count: 0, invoice_due: { cents: 8550000, kind: 'standard' },
        payment_options: { profileId: 'roofing', types: ['deposit', 'insurance_acv', 'final', 'other'], payers: ['homeowner', 'insurance', 'financing', 'other'], defaultType: 'deposit' },
        open_invoices: [inv('1', 'Insurance ACV payment - claim 4471920-CAT-2026', 8550000, 'insurance', 'insurance_acv'), inv('2', 'Change order 1: upgraded shingles on the garage and back porch', 1200000, 'homeowner'), inv('3', 'Insurance deductible', 250000, 'homeowner', 'deductible')], default_payer: null,
      })))
    },
    states: [
      { name: 'form-open', run: async (p) => { await p.getByRole('button', { name: '+ Add Payment' }).click(); await p.waitForSelector('text=Which invoice is this for? Pick one or more.') } },
      { name: 'two-picked', run: async (p) => {
        await p.getByRole('button', { name: '+ Add Payment' }).click()
        await p.getByRole('checkbox', { name: /Change order 1/ }).check()
        await p.getByRole('checkbox', { name: /deductible/ }).check()
        await p.getByPlaceholder('0.00').fill('15000')
        await p.waitForSelector('text=$500.00 stays on the job')
      } },
    ] },
  { name: 'invoice-payment-who-paid', path: '/dev-harness/invoice-payment', ready: 'text=Who paid',
    mock: async (p) => { await p.route('**/api/invoices/inv-1/payments', (route) => route.fulfill(json({
      balance: { total_cents: 8550000, applied_cents: 0, balance_cents: 8550000, is_paid: false }, applications: [],
      available_payments: [{ id: 'p1', paid_at: '2026-12-20', amount_cents: 250000, payment_type: 'other', method: 'check', remaining_cents: 250000 }],
      payment_options: { profileId: 'roofing', types: ['deposit'], payers: ['homeowner', 'insurance', 'financing', 'other'], defaultType: 'deposit' }, payer: 'insurance',
    }))) } },
  { name: 'invoice-void-keeps-money', path: '/dev-harness/invoice-void', ready: 'text=INV-26-26-0051-002',
    mock: async (p) => {
      await p.route('**/api/ops/jobs/*/invoices', (route) => route.fulfill(json({ invoices: [{ id: 'inv-2', invoice_number: 'INV-26-26-0051-002', status: 'partially_paid', invoice_kind: 'standard', total_cents: 1200000, created_at: '2026-12-12T15:00:00Z', sent_at: '2026-12-12T15:00:00Z', sent_to_email: 'pat@example.test' }, { id: 'inv-3', invoice_number: 'INV-26-26-0051-003', status: 'paid', invoice_kind: 'standard', total_cents: 250000, created_at: '2026-12-13T15:00:00Z', sent_at: '2026-12-13T15:00:00Z', sent_to_email: 'pat@example.test' }], owed: { 'inv-2': 700000, 'inv-3': 0 }, canVoidPaid: true })))
      await p.route('**/api/invoices/inv-2', (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'The $5,000.00 paid stays on this job as a credit. Nothing is refunded and the customer isn\'t emailed.', confirm_release_cents: 500000 }) }))
    },
    states: [{ name: 'asks', run: async (p) => {
      await expect(p.getByRole('button', { name: 'Void' })).toHaveCount(2) // the fully paid one too (fixed-price job)
      await p.getByRole('button', { name: 'Void' }).first().click()
      await p.getByLabel('Why are you voiding it?').fill('Wrong invoice')
      await p.getByRole('button', { name: 'Void invoice' }).click()
      await p.waitForSelector('text=stays on this job as a credit')
      await expect(p.getByRole('dialog')).toHaveCount(1)
      await p.getByRole('button', { name: 'Yes, void invoice' }).waitFor()
      // At 320 the × beside Close keeps its size.
      const size = p.viewportSize()!
      await p.setViewportSize({ width: 320, height: size.height })
      expect((await p.getByRole('button', { name: 'Close' }).locator('svg').boundingBox())!.width).toBeGreaterThanOrEqual(19)
      await p.setViewportSize(size)
    } }] },
  { name: 'materials-cost-entry', path: '/dev-harness/materials-costs', ready: 'text=Total job costs',
    states: [{ name: 'add-cost-open', run: async (p) => { await p.getByRole('button', { name: /Add a cost/i }).first().click(); await p.waitForTimeout(300) } }] },
  { name: 'customer-button-settings', path: '/dev-harness/customer-button-settings', ready: 'text=Customer button color' },
  { name: 'contract-signing', path: '/dev-harness/contract-signing', ready: 'text=Pat Customer',
    states: [{ name: 'notice-of-cancellation-open', run: async (p) => {
      await p.getByRole('button', { name: 'Notice of Cancellation' }).click()
      await p.waitForSelector('text=I HEREBY CANCEL THIS TRANSACTION.')
    } }] },
  { name: 'change-order-signing', path: '/dev-harness/change-order-signing', ready: 'text=Remaining balance $8,662.50' },
  { name: 'change-order-signing-consent', path: '/dev-harness/change-order-signing-consent', ready: 'text=CO-1',
    states: [{ name: 'decline-open', run: async (p) => {
      await p.getByRole('button', { name: /can.t sign this/i }).click()
      await p.waitForSelector('text=why you can')
    } }] },
  { name: 'signer-flow', path: '/dev-harness/signer-flow', ready: 'text=Lease agreement',
    mock: async (p) => { await p.route('**/api/signing/requests/file**', (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: Buffer.from('%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF') })) },
    states: [
      { name: 'signature-sheet', run: async (p) => { await p.getByRole('button', { name: 'Start' }).click(); await p.waitForSelector('text=Your signature') } },
    ] },
  { name: 'signing-status', path: '/dev-harness/signing-status', ready: 'text=Not opened yet',
    mock: async (p) => { await p.route('**/api/signing/change-order/co-1', (route) => route.fulfill(json({
      ready: true, title: 'Change Order CO-1', status: 'sent', statusLabel: 'Sent', sentAt: '2026-11-09T12:00:00Z', firstViewedAt: null,
      expiresAt: '2026-11-20T12:00:00Z', reminderCount: 1, remindersOn: true, customerEmail: 'pat@example.test', extendDays: 7,
    }))) },
    states: [{ name: 'void-open', run: async (p) => { await p.getByRole('button', { name: 'Void' }).click(); await p.waitForSelector('text=Why are you voiding this?') } }] },
  { name: 'crew-photo-capture', path: '/dev-harness/crew-capture', ready: 'text=Front of house', states: [{ name: 'count', run: async (p) => { await p.getByTestId('photo-count').waitFor() } }] },
  { name: 'payroll-attribution', path: '/dev-harness/payroll-attribution', ready: 'text=Payroll attribution' },
  { name: 'ops-dashboard', path: '/dev-harness/ops-dashboard', ready: 'text=Operations Dashboard',
    states: [{ name: 'pipeline-tiles', run: async (p) => {
      // Five tiles in a 2-column grid with the full words (Sold / Materials / Scheduled / In progress / Completed).
      const labels = ['Sold', 'Materials', 'Scheduled', 'In progress', 'Completed']
      const xs = new Set<number>()
      for (const l of labels) {
        const el = p.getByRole('link', { name: new RegExp(`${l}$`) }).first()
        await el.waitFor()
        xs.add(Math.round((await el.boundingBox())!.x))
      }
      if (xs.size !== 2) throw new Error(`pipeline tiles should sit in 2 columns, found ${xs.size}`)
    } }] },
  { name: 'ops-schedule', path: '/dev-harness/ops-schedule?today=' + SCHEDULE_TEST_DAY, ready: 'text=Not assigned', mock: async (p) => {
      await p.route('**/api/ops/install-schedule/send-schedule', (route) => route.fulfill(json({ crews: [{ subId: 's1', name: 'Bartholomew Featherstonehaugh Exteriors', channel: 'email', to: 'bartholomew.featherstonehaugh@example.test', items: [{ id: 'w1', line: 'Moved: Lot 18 · Golden, Tue 11/10 to Thu 11/12' }] }] })))
    },
    states: [
      { name: 'send-schedule', run: async (p) => { await openScheduleTools(p); await p.getByRole('button', { name: /^Send schedule/ }).click(); await p.waitForSelector('[role=dialog] >> text=Moved: Lot 18 · Golden') } },
      // Filters sit behind one button; a filter that is on shows as a chip that takes it off again.
      { name: 'filters', run: async (p) => {
        await openScheduleTools(p)
        await p.getByRole('button', { name: 'Filters', exact: true }).click()
        await p.getByRole('button', { name: 'Status filter: Scheduled' }).click()
        await p.getByRole('button', { name: 'Filters (1)' }).waitFor()
        await p.getByRole('button', { name: 'Remove filter Scheduled' }).click()
        await p.getByRole('button', { name: 'Filters', exact: true }).waitFor()
      } },
      // Phone: no drag. Not assigned opens as a sheet; "Move…" opens the day + crew sheet with each crew's room that day.
      { name: 'tray-sheet', run: async (p) => { await p.getByRole('button', { name: /^Not assigned/ }).click(); await p.waitForSelector('[role=dialog] >> text=26-0044') } },
      { name: 'move-sheet', run: async (p) => { await p.getByRole('button', { name: /^Move .*…$/ }).first().click(); await p.waitForSelector('[role=dialog] >> text=Crew') } },
    ] },
  { name: 'ops-schedule-readonly', path: '/dev-harness/ops-schedule-readonly?today=' + SCHEDULE_TEST_DAY, ready: 'text=Not assigned',
    states: [{ name: 'no-moves', run: async (p) => { if ((await p.getByRole('button', { name: /^Move .*…$/ }).count()) !== 0) throw new Error('read-only must not move') } }] },
  { name: 'schedule-month', path: '/dev-harness/schedule-month?today=' + SCHEDULE_TEST_DAY, ready: 'text=Not assigned',
    states: [{ name: 'day-list', run: async (p) => { await p.locator('button[aria-label*=" item"]').filter({ hasText: /\d/ }).first().click(); await p.waitForSelector('text=Open the day') } },
      // Review 2026-12-23 ("booked Fri 25" not on the 25th): a booking lands on the day it says, after the board reads again.
      { name: 'booked-lands-on-its-day', run: async (p) => {
        await statefulBoard(p)
        await p.getByRole('button', { name: 'Next month' }).click()
        await p.getByRole('button', { name: 'Previous month' }).click()
        await p.getByRole('button', { name: /^Not assigned/ }).click()
        await p.getByRole('button', { name: /^Move 88 Oak Lane/ }).first().click()
        const dayBtn = p.locator('[role=dialog] fieldset').first().locator('button').nth(2)
        const [wd, md] = (await dayBtn.locator('span').allInnerTexts()).map((t) => t.trim())
        const cell = p.locator(`button[aria-label^="${wd}, ${md}: "]`).first()
        const count = async () => Number(/: (\d+) item/.exec((await cell.getAttribute('aria-label')) ?? '')?.[1] ?? NaN)
        const before = await count()
        await dayBtn.click()
        await p.locator('[role=dialog]').getByRole('radio', { name: /Hernandez/ }).click()
        await p.locator('[role=dialog]').getByRole('button', { name: /^Book / }).click()
        await p.waitForSelector('[role=dialog]', { state: 'detached' })
        await p.waitForFunction(([label, n]) => document.querySelector(`button[aria-label^="${label}: ${n} item"]`), [`${wd}, ${md}`, before + 1] as const, { timeout: 10_000 })
      } },
      // Critique 1 blocker: a DRAG from Not assigned shows on the day at once (while the save is still out) and leaves the panel;
      // it stays after the save. Desktop width on the phone device (drag is a desktop gesture).
      { name: 'drag-drop-shows-at-once', run: async (p) => {
        const board = await statefulBoard(p, { hold: true })
        const phone = p.viewportSize()
        await p.setViewportSize({ width: 1366, height: 900 })
        await p.waitForSelector('aside[aria-label="Not assigned"] [data-card]')
        const label = dayLabelIn(3)
        const cell = p.locator(`button[aria-label^="${label}: "]`).first()
        const card = p.locator('aside[aria-label="Not assigned"] [data-card]').first()
        const key = await card.getAttribute('data-card')
        await card.dragTo(cell)
        // While the save is still out: on the day, gone from Not assigned, badge counts down.
        await p.waitForSelector(`[data-bar="${key}"]`, { timeout: 5_000 })
        if (await p.locator(`aside[aria-label="Not assigned"] [data-card="${key}"]`).count()) throw new Error('still in Not assigned while saving')
        await p.waitForSelector('text=Everything’s on the schedule')
        board.release()
        await p.waitForSelector('text=Hernandez Roofing and Exteriors LLC · Bill Cox')
        await p.waitForTimeout(500)
        if (!(await p.locator(`[data-bar="${key}"]`).count())) throw new Error('bounced back after the save')
        if (await p.locator(`aside[aria-label="Not assigned"] [data-card="${key}"]`).count()) throw new Error('back in Not assigned after the save')
        // The page checks below (tap targets, sideways scroll) are the phone standard: back to the phone's size.
        if (phone) await p.setViewportSize(phone)
      } },
      // Critique 1: a drop on a company holiday asks first ("Book Bill Cox on Founders Day?"), Book books it.
      { name: 'holiday-confirm', run: async (p) => {
        const label = dayLabelIn(3)
        await statefulBoard(p, { holidays: { [ymdIn(3)]: 'Founders Day' } })
        await p.getByRole('button', { name: 'Next month' }).click()
        await p.getByRole('button', { name: 'Previous month' }).click()
        await p.waitForSelector(`button[aria-label^="${label}: "][aria-label$="Founders Day"]`)
        await p.getByRole('button', { name: /^Not assigned/ }).click()
        await p.getByRole('button', { name: /^Move 88 Oak Lane/ }).first().click()
        const [wd, md] = label.split(', ')
        await p.locator('[role=dialog] fieldset').first().locator('button', { hasText: md }).filter({ hasText: wd }).click()
        await p.locator('[role=dialog]').getByRole('radio', { name: /Hernandez/ }).click()
        await p.locator('[role=dialog]').getByRole('button', { name: /^Book / }).click()
        await p.waitForSelector('text=on Founders Day?')
        await p.getByRole('button', { name: 'Book', exact: true }).click()
        await p.waitForSelector(`button[aria-label^="${label}: 1 item"]`, { timeout: 10_000 })
      } }] },
  { name: 'referral-partners', path: '/dev-harness/referral-partners', ready: 'text=Concord Realty Group',
    states: [{ name: 'ticker', run: async (p) => {
      // Four tiles; the three partner counts open a list scope, and the scope buttons (now with Opening soon) wrap instead of scrolling sideways.
      await p.waitForSelector('text=Opening soon >> visible=true')
      const hrefs = await p.locator('section[aria-label="Referral partners at a glance"] a').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
      if (hrefs.length !== 4 || !hrefs.slice(0, 3).every((h) => h && h.startsWith('/referral-partners?scope='))) throw new Error(`partner tiles should open list scopes: ${hrefs.join(' ')}`)
    } }] },
  { name: 'referral-partner', path: '/dev-harness/referral-partner', ready: 'text=Touch history', mock: async (p) => {
    await p.route('**/api/referral-partners/rp1', (route) => route.fulfill(json({ partner: HARNESS_PARTNERS.partners[0], can_work: true, can_manage: true, touches: [], assignment_log: [], referred_count: 3, jobs_sold: 1, revenue_sold: 14200 }))) },
    states: [{ name: 'admin-open', run: async (p) => { await p.getByRole('button', { name: 'Reassign or open up' }).click(); await p.waitForSelector('text=Mark Company Relationship') } }] },
  { name: 'referral-partners-manage', path: '/dev-harness/referral-partners-manage', ready: 'text=Partner types', mock: async (p) => {
    await p.route('**/api/referral-partners/reports**', (route) => route.fulfill(json({ rows: [{ name: 'Concord Realty Group of the Carolinas', assigned_to: 'Sam Closer', referred: 3, jobs_sold: 1, revenue: 14200 }] })))
    await p.route('**/api/referral-partner-types', (route) => route.fulfill(json({ types: [{ id: 't1', name: 'Realtor', is_active: true, inactivity_days: 60 }] }))) } },
  { name: 'inside-sales', path: '/dev-harness/inside-sales', ready: 'text=Featherstonehaugh' },
  // What an owner or manager sees: the whole list, not one lead at a time.
  { name: 'inside-sales-list', path: '/dev-harness/inside-sales?view=list', ready: 'text=Featherstonehaugh', mock: async (p) => {
    await p.route('**/api/opportunities/inside-sales', (route) => route.fulfill(json({ ...HARNESS_INSIDE_SALES, canSelfAssign: false }))) },
    states: [{ name: 'more', run: async (p) => { await p.locator('.look-card').getByRole('button', { name: 'More', exact: true }).first().click(); await p.waitForSelector('[role=dialog] >> text=Schedule back') } }] },
  { name: 'incentives', path: '/dev-harness/incentives', ready: 'text=Doors Knocked',
    states: [{ name: 'leaderboard', run: async (p) => { await p.getByRole('button', { name: /Leaderboard/i }).first().click(); await p.getByRole('region', { name: 'Leader' }).waitFor() } },
      { name: 'points-board', run: async (p) => { await p.getByRole('button', { name: 'Leaderboard', exact: true }).click(); await p.getByRole('tab', { name: 'Points', exact: true }).or(p.getByRole('button', { name: 'Points', exact: true })).first().click(); await p.waitForSelector('text=1,240 >> visible=true'); await p.waitForSelector('text=Spending them never moves you down >> visible=true') } }] },
  // A company that does not use points: the leaderboard has no Points tab.
  { name: 'incentives-no-points', path: '/dev-harness/incentives-no-points', ready: 'text=Doors Knocked',
    states: [{ name: 'leaderboard', run: async (p) => { await p.getByRole('button', { name: /Leaderboard/i }).first().click(); await p.getByRole('region', { name: 'Leader' }).waitFor()
      if (await p.getByRole('tab', { name: 'Points', exact: true }).or(p.getByRole('button', { name: 'Points', exact: true })).count()) throw new Error('no Points tab for a company without points') } }] },
  // Sisu leaderboard, a person's page and their badges (made-up people; 0, 1 and 24 badges).
  ...([0, 1, 24] as const).map((n) => ({ name: `sisu-person-${n}-badges`, path: '/dev-harness/sisu-look?page=board', ready: 'text=Leading by 2',
    mock: async (p: Page) => { await p.route('**/api/sisu/people/u*', (route) => route.fulfill(json(harnessPerson({ badges: n, me: n === 1 })))) },
    states: [{ name: 'person', run: async (p: Page) => { await p.getByRole('button', { name: /Dana K/ }).first().click(); await p.getByRole('dialog').getByText(n === 0 ? 'No badges yet' : n === 1 ? '1 badge' : '24 badges').waitFor() } },
      { name: 'badge-detail', run: async (p: Page) => { await p.getByRole('button', { name: /Dana K/ }).first().click(); await p.getByRole('button', { name: 'About the 15 Sales badge' }).click(); await p.waitForSelector('text=How to earn it') } },
      ...(n > 1 ? [{ name: 'see-all', run: async (p: Page) => { await p.getByRole('button', { name: /Dana K/ }).first().click(); await p.getByRole('button', { name: 'See all' }).click(); await p.getByRole('list', { name: 'All badges' }).waitFor() } }] : [])] })),
  // Sisu Phase 2: the live contest board (names, ranks, counts; no dollars), the contests list + create form, the prize store.
  { name: 'sisu-contest', path: '/dev-harness/sisu-contest', ready: 'text=Standings', mock: async (p) => { await p.route('**/api/sisu/contests/c1', (route) => route.fulfill(json(HARNESS_SISU_CONTEST))) },
    states: [{ name: 'no-dollars', run: async (p) => { const t = await p.locator('main, body').first().innerText(); if (/\$\d/.test(t)) throw new Error('a rep board must never show dollars') } }] },
  // The live stage with "Your race", a tie, the win screen and "My prize" (made-up people).
  { name: 'sisu-contest-stage', path: '/dev-harness/sisu-look?page=contest&state=sales', ready: 'text=2 more sales to pass Luis', mock: prizeStoreMock },
  { name: 'sisu-contest-tie', path: '/dev-harness/sisu-look?page=contest&state=tie', ready: 'text=Tied for 1st', mock: prizeStoreMock },
  { name: 'sisu-win', path: '/dev-harness/sisu-look?page=win', ready: 'text=Share', mock: prizeStoreMock },
  { name: 'sisu-my-prize', path: '/dev-harness/sisu-look?page=store', ready: 'text=My prize', mock: prizeStoreMock,
    states: [{ name: 'chasing', run: async (p) => { await p.getByRole('button', { name: /Cooler backpack/ }).click(); await p.waitForSelector('text=160 to go >> visible=true') } }] },
  { name: 'sisu-contests', path: '/dev-harness/sisu-contests', ready: 'text=December season',
    states: [{ name: 'create-form', run: async (p) => { await p.getByRole('button', { name: 'New contest' }).click(); await p.getByRole('button', { name: /Team vs team/ }).click(); await p.waitForSelector('text=Teams (2 to 6) >> visible=true') } }] },
  { name: 'sisu-store', path: '/dev-harness/sisu-store', ready: 'text=Requested', mock: prizeStoreMock,
    states: [{ name: 'request-confirm', run: async (p) => { await p.getByRole('button', { name: 'Request', exact: true }).first().click(); await p.waitForSelector('text=Request Coffee gift card? >> visible=true'); await p.waitForSelector('text=440 → 40 to spend after this >> visible=true')
      // Focus starts on Cancel, so Enter never spends points.
      if ((await p.evaluate(() => document.activeElement?.textContent)) !== 'Cancel') throw new Error('the request sheet must open with focus on Cancel') } }] },
  // Points for work: the "How you earn points" box on My Sisu and in the store, and the owner's settings.
  { name: 'sisu-my-points', path: '/dev-harness/sisu-my-points', ready: 'text=Focus: Appointments sat are worth double',
    states: [{ name: 'owner-words', run: async (p) => { await p.getByRole('link', { name: /Set your team/ }).waitFor(); await p.waitForSelector('text=A heat is a goal with a deadline >> visible=true'); await p.waitForSelector('text=Owners and office staff don >> visible=true'); if (await p.getByText(/contact your manager/i).count()) throw new Error('an owner sets the goals: never send them to a manager') } }] },
  { name: 'sisu-store-work', path: '/dev-harness/sisu-store-work', ready: 'text=usually 20, up to 5 a day', mock: prizeStoreMock },
  { name: 'admin-sisu-points', path: '/dev-harness/admin-sisu-points', ready: 'text=Most per day',
    states: [{ name: 'focus', run: async (p) => { await p.getByRole('button', { name: 'Add focus' }).scrollIntoViewIfNeeded(); await p.getByRole('button', { name: 'End now' }).waitFor(); await p.getByRole('button', { name: 'Remove' }).waitFor(); await p.waitForSelector('text=Yeti Mug, 100 points: less than one busy day >> visible=true') } }] },
  { name: 'sisu-store-empty', path: '/dev-harness/sisu-store-empty', ready: 'text=No prizes yet', mock: prizeStoreMock },
  { name: 'sisu-store-manage', path: '/dev-harness/sisu-store-manage', ready: 'text=To approve (2)', mock: prizeStoreMock,
    states: [
      { name: 'decline', run: async (p) => { await p.getByRole('button', { name: 'Decline' }).first().click(); await p.waitForSelector('text=will see this >> visible=true') } },
      { name: 'prizes', run: async (p) => { await p.getByRole('tab', { name: 'Prizes' }).click(); await p.getByRole('button', { name: 'Retired (1)' }).click(); await p.waitForSelector('text=Old hoodie >> visible=true') } },
      { name: 'prize-form', run: async (p) => { await p.getByRole('tab', { name: 'Prizes' }).click(); await p.getByRole('button', { name: '+ New prize' }).click(); await p.waitForSelector('text=New prize >> visible=true') } },
      { name: 'points', run: async (p) => { await p.getByRole('tab', { name: 'Points' }).click(); await p.waitForSelector('text=Adjust points >> visible=true'); await p.getByLabel('Person').selectOption({ label: 'Riley Setter' }); await p.waitForSelector('text=440 free >> visible=true') } },
    ] },
  { name: 'projects', path: '/dev-harness/projects', ready: 'text=Featherstonehaugh >> visible=true',
    states: [
      // Opens on Active, 20 at a time; each trade shows; the tiles, trade and status narrow; only the status choice is remembered.
      { name: 'tiles-trades-and-status', run: async (p) => {
        const cards = p.locator('a[data-row-link]:visible')
        const tile = (name: string) => p.getByTestId('filter-tiles').getByRole('button', { name: new RegExp(`^${name}`) })
        const must = async (n: number, what: string) => { await expect(cards, what).toHaveCount(n) }
        await must(20, 'the first 20 of 35 active')
        await p.getByRole('button', { name: 'Show 15 more of 35' }).click()
        await must(35, 'show more')
        const first = await cards.first().innerText()
        if (!first.includes('Roofing') || !first.includes('Gutters')) throw new Error(`both trades: ${first}`)
        // Two by two, every tile whole on the screen.
        const boxes = await Promise.all(['Active', 'Left to collect', 'On hold or stuck', 'Starting this week'].map(async (n) => (await tile(n).boundingBox())!))
        if (boxes[0].y !== boxes[1].y || boxes[2].y !== boxes[3].y || boxes[2].y <= boxes[0].y) throw new Error('tiles two by two')
        await tile('On hold or stuck').click()
        await must(4, 'on hold or stuck')
        await expect(cards.first(), 'longest first').toContainText('Lot Fourteen Homes')
        await tile('On hold or stuck').click()
        await tile('Starting this week').click()
        await must(1, 'this week')
        await p.getByLabel('Sort').selectOption('name')
        await tile('Active').click()
        // A search that only finds finished work says where; the words stay when it is shown.
        const box = p.getByRole('searchbox', { name: 'Name, address or crew' })
        await box.fill('grace concord')
        await p.getByText('1 match in Done').waitFor()
        await p.getByRole('button', { name: 'Show it' }).click()
        await must(1, 'the one in Done')
        await box.fill('no such customer')
        await p.getByText('No projects match').waitFor()
        await p.getByRole('button', { name: 'Show active projects' }).click()
        if ((await box.inputValue()) !== '') throw new Error('Show active projects should empty the box')
        await must(20, 'back to Active')
        await p.getByLabel('Trade').selectOption('gutters')
        await must(1, 'gutters')
        await p.getByRole('group', { name: 'Status' }).getByRole('button', { name: /^Done/ }).click()
        await p.reload()
        // The saved choice is applied after hydration, over the Active default.
        await p.locator('button[aria-pressed=true]', { hasText: 'Done' }).waitFor()
      } },
    ] },
  { name: 'projects-closer', path: '/dev-harness/projects?who=closer', ready: 'text=Dana Whitfield >> visible=true',
    states: [{ name: 'no-owed', run: async (p) => {
      if (/owed/i.test(await p.locator('main').innerText()) || (await p.getByTestId('filter-tiles').innerText()).includes('$')) throw new Error('a closer gets no Owed tile, no owed on a card and no dollar totals')
    } }] },
  { name: 'projects-empty', path: '/dev-harness/projects?who=empty', ready: 'text=No projects yet' },
  { name: 'projects-owed-failed', path: '/dev-harness/projects?who=failed', ready: 'text=What is owed could not be loaded' },
  { name: 'ops-board', path: '/dev-harness/ops-board', ready: 'text=26-0041',
    states: [
      // The tiles filter the board; List and Board are one switch; Calendar is a link to the existing month view.
      { name: 'stage-tile', run: async (p) => { await p.getByRole('button', { name: /^Scheduled/ }).first().click(); await p.locator('#work-group-scheduled').waitFor(); if (await p.locator('#work-group-in_progress').count()) throw new Error('only the picked stage should show') } },
      // A phone has one list and the Calendar link; Board / List are a computer's.
      { name: 'calendar-link', run: async (p) => { if ((await p.getByRole('link', { name: 'Calendar', exact: true }).first().getAttribute('href')) !== '/ops/schedule?view=month') throw new Error('Calendar should open the month view') } },
      { name: 'mine-chip', run: async (p) => { await p.getByRole('button', { name: /^Filters/ }).click(); await p.getByRole('button', { name: 'Mine', exact: true }).click(); await p.waitForTimeout(200) } },
      { name: 'on-hold-chip', run: async (p) => { await p.getByRole('button', { name: /^Filters/ }).click(); await p.getByRole('button', { name: 'On hold', exact: true }).click(); await p.waitForTimeout(200) } },
      { name: 'done-fold', run: async (p) => { const done = p.locator('#work-group-done'); if (await done.count()) await done.locator('summary').click() } },
      // A row opens in the side panel (the list stays); the address carries it, and Back closes it.
      { name: 'job-panel', run: async (p) => {
        await p.getByRole('link', { name: /26-0041/ }).first().click()
        const panel = p.getByTestId('side-panel')
        await panel.getByRole('tab', { name: 'Money' }).click()
        await panel.getByText('Costs', { exact: true }).waitFor()
        if (!/open=.+&tab=money/.test(p.url())) throw new Error(`panel should be in the address: ${p.url()}`)
        await p.goBack()
        await panel.waitFor({ state: 'detached' })
        await p.getByRole('link', { name: /26-0041/ }).first().click()
        await panel.getByRole('tab', { name: 'History' }).click()
      } },
    ] },
  // Long names wrap inside their row; nothing pushes the page sideways (the spec's standard checks run on this screen).
  { name: 'ops-board-long', path: '/dev-harness/ops-board-long', ready: 'text=26-0041' },
  { name: 'ops-board-lots', path: '/dev-harness/ops-board-lots', ready: 'text=26-0041',
    states: [
      // A development is ONE collapsed row until tapped (it opens by itself when it holds a flagged job or a filter is on).
      { name: 'lots-group', run: async (p) => { const head = p.getByRole('button', { name: /Oak Ridge Estates/ }).first(); if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click(); const more = p.getByRole('button', { name: 'Show lots' }).first(); if (await more.count()) await more.click(); await p.waitForSelector('text=26-0047 >> visible=true') } },
    ] },
  { name: 'job-page', path: '/dev-harness/job-page', ready: 'text=26-0042', mock: mockJob0037,
    states: [
      // Tabs: only the chosen one shows; a phone has all six on screen.
      { name: 'trades-card-contained', run: async (p: Page) => { await expectTradesCardContained(p, async () => { await openJobTab(p, 'crews') }, { addCost: true }) } },
      ...(['materials', 'money', 'files'] as const).map((key) => ({
        name: `section-${key}`,
        run: async (p: Page) => { await openJobTab(p, key); await p.waitForTimeout(300) },
      })),
      { name: 'notes-bar', run: async (p: Page) => { const bar = p.getByTestId('job-phone-bar'); if ((await bar.count()) && (await bar.isVisible())) { await bar.getByRole('button', { name: 'Notes' }).click(); await p.waitForSelector('[data-testid=job-side-panel] >> visible=true') } } },
      // History is on the Activity tab.
      { name: 'history-open', run: async (p: Page) => { await openJobTab(p, 'notes'); await p.waitForSelector('text=Status: Sold → Scheduled >> visible=true') } },
    ] },
  { name: 'insurance-claim', path: '/dev-harness/insurance-claim', ready: 'text=Depreciation package', mock: claimScreenMock,
    states: [
      { name: 'package-preview', run: async (p) => { await p.getByRole('button', { name: 'Review package' }).click(); await p.waitForSelector('text=Send to the adjuster'); await p.waitForSelector('text=Show line prices on the invoice') } },
    ] },
  { name: 'purchase-orders-sold', path: '/dev-harness/purchase-orders-sold', ready: 'text=Order what was sold',
    states: [
      { name: 'order-what-was-sold', run: async (p) => { await p.getByRole('button', { name: 'Order what was sold' }).click(); await p.waitForSelector('text=New purchase order'); await p.waitForSelector('input[value="Sod, Bermuda (pallet)"]') } },
    ] },
  { name: 'purchase-orders', path: '/dev-harness/purchase-orders', ready: 'text=Gravel Guys Hauling',
    states: [
      // The 4-tap path: + Purchase order, vendor, Review & send, Send.
      { name: 'new-order', run: async (p) => { await p.getByRole('button', { name: '+ Purchase order' }).click(); await p.waitForSelector('text=New purchase order') } },
      { name: 'review-before-sending', run: async (p) => {
        await p.getByRole('button', { name: '+ Purchase order' }).click()
        await p.getByRole('radio', { name: /Concord Lumber Supply/ }).click()
        await p.getByPlaceholder('What are you ordering?').first().fill('2x6 lumber')
        await p.getByRole('button', { name: 'Review & send' }).click()
        await p.waitForSelector('text=Send to Concord Lumber Supply')
      } },
      { name: 'receive', run: async (p) => { await p.getByRole('button', { name: 'Mark received' }).click(); await p.waitForSelector('role=dialog[name="Mark received"]') } },
      { name: 'vendor-bill', run: async (p) => { await p.getByRole('button', { name: 'Add supplier bill' }).click(); await p.waitForSelector('role=dialog[name="Add supplier bill"]') } },
    ] },
  { name: 'supplier-orders', path: '/dev-harness/supplier-orders', ready: 'text=Supplier orders',
    states: [
      { name: 'preview-open', run: async (p) => { await p.getByRole('button', { name: /Send order to ABC Supply/ }).click(); await p.waitForSelector('text=Send to ABC Supply') } },
      { name: 'add-another-supplier', run: async (p) => {
        await p.getByRole('button', { name: '+ Add another supplier' }).click()
        await p.getByRole('dialog', { name: 'New purchase order' }).waitFor()
      } },
      // One tap: pick another supplier -> one PATCH per trade on the card, never a send, no extra screen.
      { name: 'switch-supplier', run: async (p) => {
        const calls: string[] = []
        await p.route('**/api/ops/jobs/*/supplier-orders**', (route) => {
          const r = route.request()
          if (r.method() === 'PATCH') { calls.push(`PATCH ${r.postData()}`); return route.fulfill(json({ ok: true })) }
          if (r.method() === 'POST') calls.push('POST')
          return route.fallback()
        })
        const pick = p.getByLabel('Supplier', { exact: true }).first()
        await pick.selectOption({ label: 'QXO' })
        await expect.poll(() => calls.filter((c) => c.startsWith('PATCH')).length).toBe(2)
        if (calls.filter((c) => c.startsWith('PATCH')).length !== 2 || calls.includes('POST')) throw new Error(`unexpected calls: ${calls.join(' | ')}`)
        if (await p.getByRole('dialog').count()) throw new Error('a dialog opened after switching the supplier')
      } },
    ] },
  { name: 'reports-home', path: '/dev-harness/reports-home', ready: 'text=Inspections set' },
  { name: 'reports-explore', path: '/dev-harness/reports-explore', ready: 'text=Money',
    states: [
      { name: 'chart', run: async (p) => { await openSalesByCloser(p); await p.waitForSelector('text=Nathan Hall') } },
      { name: 'table', run: async (p) => { await openSalesByCloser(p); await p.getByRole('button', { name: 'Hide chart' }).click(); await p.waitForSelector('table') } },
      { name: 'drill', run: async (p) => { await openSalesByCloser(p); await p.getByRole('button', { name: /^Nathan Hall/ }).first().click(); await p.getByRole('button', { name: /^Remove filter/ }).waitFor() } },
      { name: 'change-report', run: async (p) => {
        await openSalesByCloser(p)
        await p.getByRole('button', { name: 'Change report' }).click()
        await p.getByRole('dialog', { name: 'Change report' }).getByRole('button', { name: 'Sales by closer' }).waitFor()
      } },
    ] },
  { name: 'job-sheets-editor', path: '/dev-harness/job-sheets', ready: 'text=Scope of work',
    states: [{ name: 'editing', run: async (p) => { await p.locator('textarea').first().click(); await p.locator('textarea').first().fill('Edited scope for the crew.'); await p.waitForTimeout(200) } }] },
  { name: 'dashboard-tiles', path: '/dev-harness/dashboard', ready: 'text=Doors',
    states: [{ name: 'numbers-only', run: async (p) => {
      // The sections that duplicated other screens are gone (Today has appointments; the menu has actions and Reports).
      for (const gone of ['Upcoming Appointments', 'Quick Actions', 'Recent Activity', 'Custom Reports']) {
        if ((await p.getByText(gone, { exact: true }).count()) > 0) throw new Error(`dashboard still shows "${gone}"`)
      }
      await p.getByText('Progress vs goals').waitFor()
    } }] },
  { name: 'dashboard-cards-lawn', path: '/dev-harness/dashboard-cards', ready: 'text=Billed this week',
    states: [{ name: 'lawn-words-only', run: async (p) => {
      // A lawn company's dashboard has money, recurring, work and sales cards and two leaderboards — and none of the door-knocking words.
      await p.getByText('Visits done').first().waitFor()
      await p.getByRole('heading', { name: 'Crews' }).waitFor()
      await p.getByRole('heading', { name: 'Salespeople' }).waitFor()
      const text = await p.locator('main, body').first().innerText()
      for (const gone of [/\bdoors?\b/i, /\binspections?\b/i, /\bsits?\b/i, /\bclosers?\b/i, /\bcontacts?\b/i]) {
        if (gone.test(text)) throw new Error(`lawn dashboard still says ${gone}`)
      }
    } }] },
  { name: 'dashboard-office', path: '/dev-harness/dashboard-office', ready: 'text=Skipped visits',
    states: [{ name: 'todays-problems', run: async (p) => {
      await p.getByRole('heading', { name: 'Visits carried over' }).waitFor()
      await p.getByText('Mow — Rivera, 14 Oak Lane').waitFor()
      // The office view carries no money anywhere.
      const text = await p.locator('main, body').first().innerText()
      if (/\$\s?\d/.test(text)) throw new Error('office dashboard shows a dollar amount')
    } }] },
  { name: 'dashboard-my-day', path: '/dev-harness/dashboard-my-day', ready: 'text=My day',
    mock: async (p) => {
      await p.route('**/api/time/clock', (route) => route.fulfill(json(HARNESS_JOB_CLOCK_SELF)))
    },
    states: [{ name: 'stops-and-clock', run: async (p) => {
      await p.getByText('Gate code 4471').waitFor()
      await p.getByText('1 done · 2 left').waitFor()
      const text = await p.locator('main, body').first().innerText()
      if (/\$\s?\d/.test(text)) throw new Error('My day shows a dollar amount')
    } }] },
  { name: 'dashboard-empty', path: '/dev-harness/dashboard-empty', ready: 'text=let’s get you started',
    states: [{ name: 'what-to-do-next', run: async (p) => {
      await p.getByRole('link', { name: 'Finish setup' }).waitFor()
    } }] },
  { name: 'dashboard-role-owner', path: '/dev-harness/dashboard-role-owner', ready: 'text=Sold this month by rep',
    mock: async (p) => { await p.route('**/api/dashboard/team-stats**', (route) => route.fulfill(json(HARNESS_TEAM_STATS))) },
    states: [{ name: 'owner-preset', run: async (p) => {
      await p.getByRole('heading', { name: 'Monthly goal' }).waitFor()
      await p.getByText('Owners only').waitFor()
      await p.getByText('$8,000 short. Raise rep goals.').waitFor()
      await p.getByText('Jordan Rivera').first().waitFor() // the scoreboard is on by default for owners
      // the numbers end on the server's values
      await p.getByText('$112,560').first().waitFor()
    } }, { name: 'stage-opens-its-jobs', run: async (p) => {
      await expect(async () => {
        await p.locator('[data-segment="scheduled"]').click()
        await expect(p.locator('[data-drill="production-progress.scheduled"] a')).toHaveCount(9, { timeout: 2000 })
      }).toPass()
    } }] },
  { name: 'dashboard-role-ops', path: '/dev-harness/dashboard-role-ops', ready: 'text=Production progress',
    states: [{ name: 'ops-preset', run: async (p) => {
      await p.getByText('To schedule').first().waitFor()
      await p.getByText('Jobs to schedule').waitFor()
      const text = await p.locator('main, body').first().innerText()
      if (/\$\s?\d/.test(text)) throw new Error('ops dashboard shows a dollar amount')
      if ((await p.getByText('Team scoreboard').count()) > 0) throw new Error('the scoreboard is on in the ops preset')
    } }] },
  { name: 'dashboard-role-sales', path: '/dev-harness/dashboard-role-sales', ready: 'text=Your goal this month',
    mock: async (p) => {
      await p.route('**/api/dashboard/team-stats**', (route) => route.fulfill(json(HARNESS_TEAM_STATS)))
      await p.route('**/api/dashboard/layout', (route) => route.fulfill(json({ ok: true })))
    },
    states: [
      { name: 'sales-preset', run: async (p) => {
        await p.getByRole('button', { name: 'Sales', exact: true }).click()
        await p.getByText('2 sales to go').waitFor()
        await p.getByRole('button', { name: 'Dollars', exact: true }).click()
        await p.getByText('$16,800 to go').waitFor()
      } },
      { name: 'customize', run: async (p) => {
        await p.getByRole('button', { name: 'Customize' }).click()
        await p.getByRole('button', { name: 'Save layout' }).waitFor()
        if (await p.getByText('Unsaved changes').isVisible()) throw new Error('Unsaved changes shown before any change')
        await p.getByRole('button', { name: 'Move Deals by stage up' }).click()
        await p.getByRole('button', { name: 'Hide' }).first().click()
        await p.getByText('Unsaved changes').waitFor()
        await p.getByRole('button', { name: 'Add' }).first().waitFor()
        await p.getByText('Reset to standard').waitFor()
      } },
    ] },
  { name: 'dashboard-cards-editor', path: '/dev-harness/dashboard-cards-editor', ready: 'text=Cards shown',
    mock: async (p) => {
      let saved: unknown = null
      await p.route('**/api/admin/dashboard-cards', async (route) => {
        const m = route.request().method()
        if (m === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill(json({ ok: true, cards: [] })) }
        return route.fulfill(json(saved ? { ...HARNESS_DASHBOARD_CARDS_API, cards: (saved as { cards: unknown[] }).cards } : HARNESS_DASHBOARD_CARDS_API))
      })
    },
    states: [{ name: 'add-reorder-save', run: async (p) => {
      await p.getByRole('button', { name: 'Add Quotes won' }).click()
      await p.getByRole('button', { name: 'Move Quotes won up' }).click()
      await p.getByLabel(/Goal/).first().fill('30000')
      await p.getByRole('button', { name: 'Save cards' }).click()
      await p.getByText('Saved. The dashboard shows this list now.').waitFor()
      // A card with no data source is listed, greyed, with the reason — and has no Add button.
      await p.getByText('Not available yet').click()
      await p.getByText('Visit hours vs plan').waitFor()
      if ((await p.getByRole('button', { name: 'Add Visit hours vs plan' }).count()) > 0) throw new Error('a card with no source can be added')
    } }] },
  { name: 'bonuses', path: '/dev-harness/bonuses', ready: 'text=Bonuses', mock: async (p) => {
    const line = (id: string, name: string, type: string, amount: number) => ({ id, org_id: 'o1', payroll_period_id: 'p1', user_id: `u-${id}`, bonus_type: type, amount, description: 'Week 1: 400 doors and 4 inspections', status: 'pending_approval', reviewed_by: null, reviewed_at: null, review_note: null, created_at: '2026-11-09T12:00:00Z', user: { id: `u-${id}`, full_name: name, role: 'setter' }, period: { id: 'p1', period_label: 'Nov 2 - Nov 8', cutoff_at: null, lock_at: null, scheduled_pay_date: '2026-11-13T12:00:00Z', status: 'open' }, reviewer: null })
    await p.route('**/api/admin/payroll/bonus-lines**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bonus_lines: [line('1', 'Jordan Setter', 'sisu_444', 250), line('2', 'Riley Setter', 'manual', 100), { ...line('3', 'Sam Closer', 'manual', 75), status: 'approved', reviewed_at: '2026-10-01T15:00:00Z' }] }) }))
  }, states: [{ name: 'cards', run: async (p) => { await p.getByRole('button', { name: 'Approve' }).first().waitFor() } },
    { name: 'ticker', run: async (p) => {
      // Three tiles (waiting, approved-not-paid, approved this week) counted from the same lines; each opens its subset (?show=).
      await p.waitForSelector('text=Waiting for approval >> visible=true')
      const hrefs = await p.locator('section[aria-label="Bonuses at a glance"] a').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
      if (hrefs.length !== 3 || !hrefs.every((h) => h && h.startsWith('/admin/bonuses?show='))) throw new Error(`bonus tiles should open a subset: ${hrefs.join(' ')}`)
    } }] },
  { name: 'nav-shell', path: '/dev-harness/nav', ready: 'text=Page content',
    states: [{ name: 'search-open', run: async (p) => { await p.route('**/api/search**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [{ kind: 'customer', id: 'c1', title: 'ASHLEY GAINES', subtitle: '1001 LYERLY RIDGE RD NW, CONCORD NC 28027 · (704)707-6274', href: '#' }, { kind: 'proposal', id: 'p1', title: 'ASHLEY P GAINES · #P-00118', subtitle: '(704)707-6274 · accepted', href: '#' }, { kind: 'job', id: 'j1', title: 'Job 26-0026', subtitle: '1001 LYERLY RIDGE RD NW · complete', href: '#' }] }) }));
      await p.getByRole('button', { name: 'Search' }).first().click(); await p.getByRole('combobox', { name: 'Search' }).fill('gaienes'); await p.waitForSelector('text=ASHLEY GAINES') } }, { name: 'search-page', run: async (p) => {
      // A page inside a closed menu section is one search away.
      await p.route('**/api/search**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [] }) }))
      await p.getByRole('button', { name: 'Search' }).first().click(); await p.getByRole('combobox', { name: 'Search' }).fill('sisu'); await p.getByRole('option', { name: /Go to Sisu/ }).waitFor() } }, { name: 'more-open', run: async (p) => { await p.getByRole('button', { name: 'More' }).click(); await p.waitForSelector('[role=dialog] >> text=Logout')
      // Sections are open in More: every page is two taps (More, then the page).
      for (const name of ['Sales', 'Money']) if ((await p.locator('[role=dialog]').getByRole('button', { name }).getAttribute('aria-expanded')) !== 'true') throw new Error(`${name} must be open in More`)
      // Dashboard, Reports and Sisu live in More, never as a 6th bottom tab
      for (const l of ['Dashboard', 'Reports', 'Sisu']) await p.locator('[role=dialog]').getByRole('link', { name: l, exact: true }).waitFor()
      for (const l of ['Dashboard', 'Reports', 'Sisu']) if ((await p.locator('nav[aria-label="Main"]').getByRole('link', { name: l, exact: true }).count()) > 0 && (await p.locator('nav[aria-label="Main"]').getByRole('link', { name: l, exact: true }).first().isVisible())) throw new Error(`${l} must not be a bottom tab`) } }] },
  { name: 'job-setup', path: '/dev-harness/job-setup', ready: 'text=Solar panel removal & reinstall', mock: async (p) => {
    await p.route('**/api/admin/job-setup/trades', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(JOB_SETUP_TRADES) }))
    await p.route('**/api/categories', (route) => route.fulfill(json({ categories: HARNESS_CATEGORIES })))
  },
    states: [
      { name: 'categories-tab', run: async (p) => { await p.getByRole('tab', { name: 'Categories' }).click(); await p.waitForSelector('text=New build'); await p.getByRole('button', { name: 'Rename' }).first().click(); await p.waitForSelector('input[aria-label="New name for Residential"]') } },
      { name: 'renaming', run: async (p) => { await p.getByRole('button', { name: 'Rename' }).first().click(); await p.waitForSelector('input[aria-label="New name for Roofing"]') } },
      { name: 'adding', run: async (p) => { await p.getByLabel('Add a trade').fill('Painting'); await p.waitForTimeout(100) } },
    ] },
  // Work categories: the one-tap picker on the customer (blank by default) and on a job ("Same as customer (…)" by default).
  { name: 'categories', path: '/dev-harness/categories', ready: 'text=Category for this job', mock: async (p) => {
    await p.route('**/api/categories', (route) => route.fulfill(json({ categories: HARNESS_CATEGORIES })))
    await p.route('**/api/customers/c1', (route) => route.fulfill(json({ customer: { id: 'c1' } })))
    await p.route('**/api/ops/jobs/j1/category', (route) => route.fulfill(json({ jobCategory: null })))
  },
    states: [
      { name: 'picked', run: async (p) => {
        const customerSave = p.waitForRequest((r) => r.url().endsWith('/api/customers/c1') && r.method() === 'PATCH')
        await p.getByRole('radio', { name: 'Commercial' }).first().click()
        const body = (await customerSave).postDataJSON()
        if (body.category !== 'commercial') throw new Error(`customer save sent ${JSON.stringify(body)}`)
        const jobSave = p.waitForRequest((r) => r.url().endsWith('/api/ops/jobs/j1/category') && r.method() === 'PATCH')
        await p.getByRole('radio', { name: 'New build' }).last().click()
        const jb = (await jobSave).postDataJSON()
        if (jb.category !== 'new_build') throw new Error(`job save sent ${JSON.stringify(jb)}`)
        await p.getByRole('radio', { name: 'Same as customer (Residential)' }).waitFor()
      } },
    ] },
  { name: 'move-from-jobber', path: '/dev-harness/move-from-jobber', ready: 'text=2. Check before anything is saved', mock: async (p) => {
    await p.route(/\/api\/admin\/import\/jobber$/, (route) => route.fulfill(json({ ready: true, runs: [HARNESS_JOBBER_RUN] })))
    await p.route(/\/api\/admin\/import\/jobber\/[^/]+$/, (route) => route.fulfill(json(HARNESS_JOBBER_STATE)))
  },
    states: [
      { name: 'columns-sheet', run: async (p) => { await p.getByRole('button', { name: /column to check/ }).click(); await p.waitForSelector('[role=dialog] >> text=Mowing height') } },
      { name: 'how-to-export', run: async (p) => { await p.getByText('How to get these files out of Jobber').click(); await p.waitForSelector('text=More Actions → Export Clients') } },
    ] },
  { name: 'move-from-jobber-done', path: '/dev-harness/move-from-jobber-done', ready: 'text=Plans to check before they start', mock: async (p) => {
    await p.route(/\/api\/admin\/import\/jobber$/, (route) => route.fulfill(json({ ready: true, runs: [{ ...HARNESS_JOBBER_RUN, status: 'done' }] })))
    await p.route(/\/api\/admin\/import\/jobber\/[^/]+$/, (route) => route.fulfill(json(route.request().method() === 'POST' ? { matches: [{ fileName: 'Jane Smith - Contract.pdf', customerId: 'c1', how: 'exact', candidates: [{ id: 'c1', name: 'Jane Smith' }], title: 'Contract' }], customers: [{ id: 'c1', name: 'Jane Smith' }, { id: 'c2', name: 'Wakulla HOA' }] } : HARNESS_JOBBER_DONE)))
  },
    states: [
      { name: 'file-match', run: async (p) => { await p.setInputFiles('input[type=file]', { name: 'Jane Smith - Contract.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') }); await p.waitForSelector('text=Add 1 file to customers') } },
    ] },
  // Pilot done + online payments on: "Run all clients now", the numbers table and a "Send card link" per autopay customer.
  { name: 'move-from-jobber-pilot', path: '/dev-harness/move-from-jobber-done', ready: 'text=Run all clients now', mock: async (p) => {
    await p.route(/\/api\/admin\/import\/jobber$/, (route) => route.fulfill(json({ ready: true, runs: [{ ...HARNESS_JOBBER_RUN, status: 'done', options: { ...HARNESS_JOBBER_RUN.options, pilot: true } }] })))
    await p.route(/\/api\/admin\/import\/jobber\/[^/]+$/, (route) => route.fulfill(json(HARNESS_JOBBER_DONE_CARDS)))
  },
    states: [
      { name: 'numbers-and-cards', run: async (p) => { await p.waitForSelector('text=Check the numbers'); await p.getByRole('button', { name: 'Send card link' }).first().waitFor() } },
    ] },
  { name: 'move-signed-docs', path: '/dev-harness/move-signed-docs', ready: 'text=2. Check who each one belongs to', mock: async (p) => {
    await p.route(/\/api\/admin\/import\/signed-docs$/, (route) => route.fulfill(json({ ready: true, runs: [HARNESS_SIGNED_RUN] })))
    await p.route(/\/api\/admin\/import\/signed-docs\/[^/]+$/, (route) => route.fulfill(json(route.request().method() === 'POST' ? { customers: [{ id: 'c1', name: 'Jane Smith' }, { id: 'c2', name: 'Wakulla HOA' }] } : HARNESS_SIGNED_STATE)))
    // Later routes win in Playwright, so the specific one is registered last.
    await p.route(/\/api\/admin\/import\/signed-docs\/held$/, (route) => route.fulfill(json(HARNESS_SIGNED_HELD)))
  },
    states: [
      { name: 'pick-someone-else', run: async (p) => { await p.getByLabel('Customer for Wakulla HOA — Repair agreement').selectOption({ label: 'Someone else…' }); await p.waitForSelector('[role=dialog] >> text=Wakulla HOA') } },
      { name: 'how-to-export', run: async (p) => { await p.getByText('How do I get these files out?').click(); await p.waitForSelector('text=Manage → select the completed envelopes') } },
    ] },
  { name: 'custom-fields-admin', path: '/dev-harness/custom-fields-admin', ready: 'text=Payment terms', mock: async (p) => {
    await p.route('**/api/admin/custom-fields', (route) => route.fulfill(json(HARNESS_CUSTOM_FIELDS)))
  },
    states: [
      { name: 'properties-tab', run: async (p) => { await p.getByRole('tab', { name: 'Properties' }).click(); await p.waitForSelector('text=Mowing day') } },
      { name: 'add-dropdown', run: async (p) => { await p.getByLabel('Field type').selectOption('dropdown'); await p.waitForSelector('text=One per line.') } },
      { name: 'choices-sheet', run: async (p) => { await p.getByRole('button', { name: 'Choices & settings' }).first().click(); await p.waitForSelector('[role=dialog] >> text=Dropdown field') } },
    ] },
  { name: 'customer-records', path: '/dev-harness/customer-records', ready: 'text=Gate code 4421', mock: async (p) => {
    await p.route('**/api/properties/**', (route) => route.fulfill(json({ property: HARNESS_PROPERTIES[0] })))
    await p.route('**/api/custom-fields/values', (route) => route.fulfill(json({ values: { 'cf-gate': 'Dana', 'cf-terms': 'Net 30' } })))
  },
    states: [
      { name: 'property-sheet', run: async (p) => { await p.getByRole('button', { name: 'Edit' }).nth(1).click(); await p.waitForSelector('[role=dialog] >> text=Gate / access notes') } },
      { name: 'add-property', run: async (p) => { await p.getByRole('button', { name: '+ Add property' }).click(); await p.waitForSelector('[role=dialog] >> text=Street address *') } },
      { name: 'details-editing', run: async (p) => { await p.getByRole('button', { name: 'Edit' }).first().click(); await p.waitForSelector('text=Payment terms *') } },
      { name: 'turned-off', run: async (p) => { await p.getByRole('button', { name: /Show properties no longer serviced/ }).click(); await p.waitForSelector('text=5 Old Shell Rd, Medart, FL 32327') } },
    ] },
  { name: 'customer-page-no-deal', path: '/dev-harness/customer-page-no-deal', ready: 'text=No deals yet.',
    states: [{ name: 'header-add-property', run: async (p) => { const b = p.locator('div.shadow', { hasText: 'Address:' }).getByRole('button', { name: '+ Add property' }); await b.waitFor({ state: 'visible' }); const box = await b.boundingBox(); if (!box || box.height < 44) throw new Error(`+ Add property is ${box?.height}px tall`); const nd = p.locator('div.shadow', { hasText: 'Address:' }).getByRole('button', { name: 'New deal', exact: true }); await nd.waitFor({ state: 'visible' }); const nb = await nd.boundingBox(); if (!nb || nb.height < 44) throw new Error(`New deal is ${nb?.height}px tall`); await b.click(); await p.waitForSelector('[role=dialog] >> text=Street address *') } }, { name: 'n-properties-link', run: async (p) => {
      // Two active properties: the header's "N properties" link takes the person to the Properties card (it is in view, not left at the top of the page).
      await p.getByRole('link', { name: '2 properties' }).click()
      await p.waitForFunction(() => { const r = document.getElementById('properties')?.getBoundingClientRect(); return !!r && r.top >= 0 && r.top < window.innerHeight })
    } }, { name: 'edit-sheet', run: async (p) => { await p.getByRole('button', { name: 'Edit', exact: true }).first().click(); await p.waitForSelector('[role=dialog] >> text=Edit customer') } }] },
  { name: 'customer-account', path: '/dev-harness/customer-account', ready: 'text=Account',
    mock: async (p) => { await p.route('**/api/referrals/from-customer**', (route) => route.fulfill(json({ referrals: [], default_bonus: 250 }))) },
    states: [{ name: 'activity-open', run: async (p) => { await p.getByText('Account activity (1)').click(); await p.waitForSelector('text=Left a voicemail') } }] },
  { name: 'customer-page-with-deal', path: '/dev-harness/customer-page-with-deal', ready: 'h1:has-text("Ashley Gaines")',
    states: [
      { name: 'header-edit-sheet', run: async (p) => { await p.getByRole('button', { name: 'More', exact: true }).click(); await p.getByRole('button', { name: 'Edit customer' }).click(); await p.waitForSelector('[role=dialog] >> text=Edit customer') } },
      // "+ Add property" sits in the header beside the address on load (the Properties card lives in Overview, which may be closed): 44px, the one add form; the buried "+ Add another property" link is gone.
      { name: 'header-add-property', run: async (p) => {
        // Phone: both adds are listed in More (the header stays short). Wider: buttons beside the address.
        const header = p.getByTestId('record-header')
        if (await p.getByRole('button', { name: '+ Add another property' }).count()) throw new Error('the buried add link still shows beside the header button')
        if ((p.viewportSize()?.width ?? 0) < 640) {
          await header.getByRole('button', { name: 'More', exact: true }).click()
          const sheet = p.getByRole('dialog', { name: 'More' })
          await sheet.getByRole('button', { name: 'New deal', exact: true }).waitFor({ state: 'visible' })
          const add = sheet.getByRole('button', { name: 'Add property', exact: true })
          const box = await add.boundingBox()
          if (!box || box.height < 44) throw new Error(`More > Add property is ${box?.height}px tall`)
          await add.click()
        } else {
          const card = p.getByTestId('property-card')
          await card.getByRole('button', { name: 'New deal', exact: true }).waitFor({ state: 'visible' })
          await card.getByRole('button', { name: '+ Add property' }).click()
        }
        await p.waitForSelector('[role=dialog] >> text=Street address *')
      } },
    ] },
  { name: 'customer-records-plain', path: '/dev-harness/customer-records-plain', ready: 'text=+ Add another property' },
  { name: 'service-plans', path: '/dev-harness/service-plans', ready: 'text=Weekly mowing & edging', mock: async (p) => {
    await p.route('**/api/customers/*/service-plans', (route) => route.fulfill(json(HARNESS_SERVICE_PLANS)))
    await p.route('**/api/service-plans/*/history', (route) => route.fulfill(json({ history: [{ id: 'h1', action: 'updated', at: '2026-11-01T12:00:00Z', by: 'Office', lines: ['Price: 45 → 55'], effect: { removed: 0, added: 0, updated: 5 } }] })))
    await p.route(/\/api\/service-plans\/[^/]+$/, (route) => route.fulfill(json({ ok: true, preview: true, effect: { removed: 5, added: 6, updated: 0 }, changes: [{ field: 'preferred_weekday', label: 'Visit day', old: 2, new: 4 }], summary: '5 upcoming visits removed, 6 added. Done, skipped and today’s visits don’t change.' })))
  },
    states: [
      { name: 'editor', run: async (p) => { await p.getByRole('button', { name: 'Edit' }).first().click(); await p.waitForSelector('[role=dialog] >> text=How often, by season'); await p.waitForSelector('[role=dialog] >> text=New price starts on') } },
      { name: 'editor-machines', run: async (p) => { await p.getByRole('button', { name: 'Edit' }).first().click(); await p.waitForSelector('[role=dialog] >> text=Machines (optional)'); await p.waitForSelector('[role=dialog] >> text=Zero-turn mower') } },
      { name: 'new-plan', run: async (p) => { await p.getByRole('button', { name: '+ Add plan' }).click(); await p.waitForSelector('[role=dialog] >> text=Plan template'); await p.getByRole('button', { name: 'Change', exact: true }).waitFor() } },
      { name: 'new-plan-details', run: async (p) => { await p.getByRole('button', { name: '+ Add plan' }).click(); await p.getByRole('button', { name: 'Change', exact: true }).click(); await p.waitForSelector('[role=dialog] >> text=How often, by season') } },
      { name: 'pause', run: async (p) => { await p.getByRole('button', { name: 'Pause' }).first().click(); await p.waitForSelector('[role=dialog] >> text=Resume on (optional)') } },
      { name: 'preview', run: async (p) => { await p.getByRole('button', { name: 'Edit' }).first().click(); await p.getByRole('button', { name: 'Next: see what changes' }).click(); await p.waitForSelector('[role=dialog] >> text=What will change') } },
      { name: 'history', run: async (p) => { await p.getByRole('button', { name: 'History' }).first().click(); await p.waitForSelector('[role=dialog] >> text=Price: 45 → 55') } },
    ] },
  { name: 'service-plans-one-time', path: '/dev-harness/service-plans', ready: 'text=One-time customer', mock: async (p) => {
    await p.route('**/api/customers/*/service-plans', (route) => route.fulfill(json({ ...HARNESS_SERVICE_PLANS, plans: [] })))
  },
    states: [{ name: 'put-on-plan', run: async (p) => { await p.getByRole('button', { name: 'Put on a plan' }).click(); await p.waitForSelector('[role=dialog] >> text=Plan template') } }] },
  { name: 'dispatch', path: '/dev-harness/dispatch', ready: 'text=Lot 18 >> nth=0', mock: async (p) => {
    const t = (id: string, sub: string, lot: string, days: number, status: string) => ({ id, job_id: `j-${id}`, job_number: `26-0${id.length}${lot.length}`, trade: 'grading', customer_name: 'DR Horton', address_text: '412 Very Long Oak Ridge Road Extension, Concord NC', lot_label: lot.split(' · ').reverse().join(' · '), community: lot.split(' · ')[0], lot: lot.split('Lot ')[1], access_notes: id === 'a' ? 'Gate code 4421. Use the side gate.' : null, scheduled_date: '2026-11-10', scheduled_time_start: days === 0.5 ? '07:00:00' : null, install_days: days, assigned_sub_id: sub, status })
    await p.route('**/api/ops/install-schedule?*', (route) => route.fulfill(json({
      subs: [{ id: 's1', company_name: 'Site Crew A' }, { id: 's2', company_name: 'Landscape Crew A' }, { id: 's3', company_name: 'Landscape Crew B' }],
      scheduled: [t('a', 's1', 'Golden · Lot 18', 1, 'scheduled'), t('b', 's1', 'Golden · Lot 19', 0.5, 'scheduled'), t('c', 's2', 'Pafford · Lot 12', 0.5, 'in_progress')],
      unscheduled: [{ id: 'q', job_id: 'j-q', job_number: '26-0022', trade: 'grading', customer_name: 'DR Horton', address_text: null, lot_label: 'Lot 22 · Pafford', community: 'Pafford', lot: '22', job_status: 'sold' }],
      orgTrades: [{ slug: 'grading', label: 'Grading' }],
    })))
    await p.route('**/api/ops/visits?*', (route) => route.fulfill(json({ visits: [{ id: 'v1', workOrderNumber: 'V-101', planName: 'Final clean', stepLabel: null, step: 'service', status: 'completed', scheduledDate: '2026-11-10', customerName: 'DR Horton', address: '42 Golden Way', community: 'Golden', lot: '42', subId: 's2', subName: 'Landscape Crew A', userId: null, userName: null, estimatedHours: 3 }] })))
    await p.route('**/api/ops/jobs?id=*', (route) => route.fulfill(json({ jobs: [{ id: 'j-a', project_id: 'p', job_number: '26-0115', status: 'scheduled', job_type: 'grading', address_text: '412 Oak Ridge Rd', sale_amount: null, sale_date: null, scheduled_date: '2026-11-10', materials_status: 'pending', permit_status: 'none', priority: 'normal', customer: { id: 'c', name: 'DR Horton', phone: '7045550101' } }] })))
    await p.route('**/api/ops/install-schedule/availability*', (route) => route.fulfill(json({ subs: [] })))
    await p.route('**/api/ops/install-schedule/assign', (route) => route.fulfill(json({ calendar: 'synced', subNotified: true })))
  },
    states: [
      { name: 'move-picker', run: async (p) => { await p.getByRole('button', { name: /^Move .+ to another crew$/ }).first().click(); await p.waitForSelector('role=group[name^="Move "]') } },
      // Phone: a tap on a card opens the "Move to…" sheet; the job itself is one more tap.
      { name: 'move-sheet', run: async (p) => { await p.locator('a[href="/ops/jobs/j-a"]').click(); await p.waitForSelector('role=dialog >> text=Landscape Crew B') } },
      { name: 'job-panel', run: async (p) => { await p.locator('a[href="/ops/jobs/j-a"]').click(); await p.getByRole('button', { name: 'Open job' }).click(); await p.waitForSelector('role=dialog >> text=DR Horton') } },
    ] },
  // A phone opens on the day-by-day week; the month grid is one pick away (Show by).
  { name: 'all-work', path: '/dev-harness/all-work', ready: 'text=Grading · 26-0201', mock: async (p) => {
    await p.route('**/api/ops/all-work*', (route) => route.fulfill(json(HARNESS_ALL_WORK)))
    await p.route('**/api/table-views*', (route) => route.fulfill(json({ views: [], view: { id: 'v', name: 'x', state: { sorting: [], search: '', filters: {} } } })))
  },
    states: [
      { name: 'day-list', run: async (p) => { await p.getByRole('button', { name: /^Tue, Nov 10/ }).click(); await p.waitForSelector('text=Green Team >> visible=true'); await p.waitForSelector('text=Rolled 2×') } },
      { name: 'month', run: async (p) => { await openScheduleTools(p); await p.getByLabel('Show by').selectOption('month'); await p.locator('button[aria-label^="Tue, Nov 10: 3 items"]').waitFor() } },
      { name: 'section-chip', run: async (p) => { await openScheduleTools(p); await p.getByLabel('Show by').selectOption('month'); await p.getByRole('button', { name: 'Filters', exact: true }).click(); await p.getByRole('button', { name: 'Grading', exact: true }).click(); await p.waitForSelector('button[aria-label^="Tue, Nov 10: 1 item"]') } },
      { name: 'status-chip', run: async (p) => { await openScheduleTools(p); await p.getByLabel('Show by').selectOption('month'); await p.getByRole('button', { name: 'Filters', exact: true }).click(); await p.getByRole('button', { name: 'Status filter: Done, ready to bill' }).click(); await p.waitForSelector('button[aria-label^="Thu, Nov 12: 1 item"]') } },
      { name: 'assignee-picker', run: async (p) => { await openScheduleTools(p); await p.getByRole('button', { name: 'Filters', exact: true }).click(); await p.getByRole('button', { name: 'Assignee', exact: true }).click(); await p.waitForSelector('text=Green Team >> visible=true') } },
    ] },
  { name: 'visits-board', path: '/dev-harness/visits-board', ready: 'text=Gate code 4421. Dog in back yard. >> nth=0', mock: async (p) => {
    await p.route(/\/api\/ops\/visits(\?.*)?$/, (route) => route.fulfill(json(HARNESS_VISITS)))
    await p.route('**/api/ops/visits/stats*', (route) => route.fulfill(json({ stats: { week: 12, weekPrev: 10, done: 4, donePrev: 5, skipped: 1, skippedPrev: 0, noCrew: 2 }, week: { weekStart: new URL(route.request().url()).searchParams.get('from'), today: '2026-11-17' } })))
    await p.route('**/api/ops/visits/*/photos', (route) => route.fulfill(json({ photos: [{ id: 'ph1', filename: 'front.jpg', created_at: '2026-11-10T15:00:00Z' }] })))
    await p.route(/\/api\/service-plans$/, (route) => route.fulfill(json({ ...HARNESS_SERVICE_PLANS, properties: [] })))
    await p.route('**/api/ops/subs/*/crew-day-link', (route) => route.fulfill(json({ path: '/crew/day/tok123' })))
    await p.route(/\/api\/ops\/visits\/crew-note/, (route) => route.fulfill(json({ note: 'Gate code changed to 9921.' })))
    await p.route(/\/api\/ops\/visits\/[^/]+\/equipment$/, (route) => route.fulfill(json({ visitId: 'v1', planId: 'pl1', status: 'scheduled', own: null, plan: ['m1'], names: { m1: 'Zero-turn mower' }, machines: [{ id: 'm1', name: 'Zero-turn mower' }, { id: 'm2', name: 'Backpack blower' }] })))
    await p.route('**/api/ops/visits/shift', (route) => route.fulfill(json({ preview: { selectionKey: 'k1', count: 9, landing: [{ day: '2026-11-18', count: 5 }, { day: '2026-11-19', count: 4 }], sample: [{ id: 'v1', from: '2026-11-17', to: '2026-11-18', what: 'Weekly mowing', customer: 'Pat Lee', crew: 'Green Crew' }], staying: { done: 2, skipped: 1 }, intoPast: 0 } })))
  },
    states: [
      { name: 'ticker', run: async (p) => {
        // Four tiles for the company's week; each opens the board on that week + list (?view=visits&from=&focus=), 2 across on a phone.
        await p.waitForSelector('text=No crew yet >> visible=true')
        const hrefs = await p.locator('section[aria-label="Visits at a glance"] a').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
        if (hrefs.length !== 4 || !hrefs.every((h) => h && /^\/ops\/schedule\?view=visits&from=\d{4}-\d{2}-\d{2}&focus=(week|done|skipped|nocrew)$/.test(h))) throw new Error(`visit tiles should open a week and list: ${hrefs.join(' ')}`)
      } },
      { name: 'skip-sheet', run: async (p) => { await p.locator('li').getByRole('button', { name: 'More', exact: true }).first().click(); await p.getByRole('button', { name: 'Skip' }).first().click(); await p.waitForSelector('[role=dialog] >> text=Why?') } },
      { name: 'roll-chips', run: async (p) => { await p.locator('li').getByRole('button', { name: 'More', exact: true }).first().click(); await p.getByRole('button', { name: 'Not ready — roll' }).first().click(); await p.getByRole('button', { name: 'Site not ready' }).waitFor(); await p.getByRole('button', { name: 'Just roll' }).waitFor() } },
      { name: 'step-result', run: async (p) => { const li = p.locator('li', { hasText: 'Dana Inspector' }); await li.getByRole('button', { name: 'More', exact: true }).click(); await li.getByRole('button', { name: 'Done', exact: true }).click(); await p.waitForSelector('[role=dialog] >> text=How did it go?') } },
      { name: 'bulk-move', run: async (p) => { await openScheduleTools(p); await p.getByRole('group', { name: 'Visit actions' }).getByRole('button', { name: 'More', exact: true }).click(); await p.getByRole('button', { name: 'Rain day — move visits' }).click(); await p.waitForSelector('[role=dialog] >> text=Move them to'); await p.getByRole('button', { name: 'Pick a day' }).click(); await p.waitForSelector('[role=dialog] >> text=New day for the first one') } },
      { name: 'bulk-move-preview', run: async (p) => { await openScheduleTools(p); await p.getByRole('group', { name: 'Visit actions' }).getByRole('button', { name: 'More', exact: true }).click(); await p.getByRole('button', { name: 'Rain day — move visits' }).click(); await p.getByRole('button', { name: 'Preview' }).click(); await p.waitForSelector('[role=dialog] >> text=9 visits will move.'); await p.getByRole('button', { name: 'Move 9 visits' }).waitFor() } },
      { name: 'crew-note', run: async (p) => { await openScheduleTools(p); await p.getByRole('button', { name: 'Filters', exact: true }).click(); await p.getByLabel('Crew', { exact: true }).selectOption({ label: 'Green Team' }); await p.getByRole('button', { name: /note for the crew/i }).first().click(); await p.waitForSelector('[role=dialog] >> text=Note for the crew (they will see this)') } },
      { name: 'visit-machines', run: async (p) => { await p.locator('li').getByRole('button', { name: 'More', exact: true }).first().click(); await p.getByRole('button', { name: 'Machines', exact: true }).first().click(); await p.waitForSelector('[role=dialog] >> text=Different machines for this visit'); await p.getByLabel('Different machines for this visit').check(); await p.waitForSelector('[role=dialog] >> text=Backpack blower') } },
      { name: 'crew-links', run: async (p) => { await openScheduleTools(p); await p.getByRole('group', { name: 'Visit actions' }).getByRole('button', { name: 'More', exact: true }).click(); await p.getByRole('button', { name: 'Crew phone links' }).click(); await p.getByRole('button', { name: 'Make link' }).first().click(); await p.getByRole('button', { name: 'Copy' }).waitFor() } },
      { name: 'more', run: async (p) => { await p.locator('li').getByRole('button', { name: 'More', exact: true }).first().click(); await p.waitForSelector('text=Add photos (drop or tap)') } },
      { name: 'visit-time', run: async (p) => {
        // Arrival window + Emergency on a visit (Service trades, 2026-12-22): the badge on the row, then the sheet from More.
        await p.waitForSelector('[data-testid=emergency-badge] >> visible=true')
        await p.waitForSelector('text=Arrive 8:00 AM – 10:00 AM >> visible=true')
        await p.locator('li').getByRole('button', { name: 'More', exact: true }).first().click()
        await p.getByRole('button', { name: 'Arrival time', exact: true }).first().click()
        await p.waitForSelector('[role=dialog] >> text=Arrival window (optional)')
        await p.getByRole('dialog').getByLabel('Emergency').waitFor()
      } },
      { name: 'new-customer', run: async (p) => { await p.getByRole('button', { name: '+ Add visit' }).click(); await p.getByRole('button', { name: 'New customer + plan', exact: true }).click(); await p.waitForSelector('[role=dialog] >> text=Customer name *') } },
      { name: 'one-off-visit', run: async (p) => {
        await p.route('**/api/customers/search*', (route) => route.fulfill(json({ customers: [{ id: 'cust-1', name: 'Pat Lee', phone: '7045550101' }] })))
        await p.route('**/api/customers/cust-1/service-plans', (route) => route.fulfill(json(HARNESS_SERVICE_PLANS)))
        await p.getByRole('button', { name: '+ Add visit' }).click(); await p.getByRole('button', { name: 'One-off visit' }).click()
        await p.getByLabel('Customer *').fill('Pat')
        await p.getByRole('button', { name: /Pat Lee/ }).click()
        await p.waitForSelector('[role=dialog] >> text=Notes for the crew')
        await p.waitForSelector('[role=dialog] >> text=Arrival window (optional)')
        await p.getByRole('button', { name: 'Add visit', exact: true }).waitFor()
      } },
    ] },
  { name: 'ready-to-bill', path: '/dev-harness/ready-to-bill', ready: 'text=Pat Lee', mock: async (p) => {
    await p.route(/\/api\/ops\/billing(\?.*)?$/, (route) =>
      route.request().method() === 'POST'
        ? route.fulfill(json({ created: [{ key: 'c:c1:2026-10', invoiceId: 'i1', invoiceNumber: 'INV-26-00016', customerName: 'Pat Lee', totalCents: 19700, sent: true, sendError: null }, { key: 'c:c2:2026-10', invoiceId: 'i2', invoiceNumber: 'INV-26-00017', customerName: 'Sam Ortiz', totalCents: 4000, sent: false, sendError: 'No email on file — left as a draft' }], alreadyBilled: [], failed: [] }))
        : route.fulfill(json(HARNESS_READY_TO_BILL)))
  },
    states: [
      { name: 'lines', run: async (p) => { await p.getByRole('button', { name: /Pat Lee/ }).click(); await p.waitForSelector('text=Sales tax') } },
      { name: 'per-visit', run: async (p) => { await p.getByRole('button', { name: 'One per visit' }).click(); await p.waitForSelector('text=5 invoices') } },
      { name: 'confirm', run: async (p) => { await p.getByRole('button', { name: /^Bill 2/ }).click(); await p.waitForSelector('[role=dialog] >> text=1 without an email stay as drafts.') } },
      { name: 'billed', run: async (p) => { await p.getByRole('button', { name: /^Bill 2/ }).click(); await p.getByRole('button', { name: 'Make and email' }).click(); await p.waitForSelector('text=Made 2 invoices · 1 emailed') } },
    ] },
  { name: 'hours-to-bill', path: '/dev-harness/hours-to-bill', ready: 'text=Pat Lee', mock: async (p) => {
    await p.route(/\/api\/ops\/hours-to-bill(\?.*)?$/, (route) =>
      route.request().method() === 'POST'
        ? route.fulfill(json({ ok: true, invoiceId: 'i9', invoiceNumber: 'INV-26-26-0141-002', totalCents: 140000, isJobInvoice: true, sent: false, sendError: null }))
        : route.fulfill(json(HARNESS_HOURS_TO_BILL)))
    await p.route('**/api/ops/hours-to-bill/*', (route) => route.fulfill(json({ ok: true })))
  },
    states: [
      { name: 'day-sheet', run: async (p) => { await p.getByRole('button', { name: /Tue, Nov 3, 2026/ }).click(); await p.waitForSelector('[role=dialog] >> text=From the clock') } },
      { name: 'edit-needs-reason', run: async (p) => { await p.getByRole('button', { name: /Tue, Nov 3, 2026/ }).click(); await p.getByLabel('Hours each').fill('5'); await p.waitForSelector('[role=dialog] >> text=Why did the hours change?') } },
      { name: 'typed-visit', run: async (p) => { await p.getByRole('button', { name: /No clock time/ }).click(); await p.waitForSelector('[role=dialog] >> text=Typed — no clock time') } },
      { name: 'type-a-day', run: async (p) => { await p.getByRole('button', { name: 'Type hours for a day' }).click(); await p.waitForSelector('[role=dialog] >> text=Day worked') } },
      { name: 'billed', run: async (p) => { await p.getByRole('button', { name: /^Bill 2 days/ }).click(); await p.waitForSelector('text=INV-26-26-0141-002') } },
      { name: 'unapprove', run: async (p) => { await p.getByText('Billed (1)').click(); await p.getByRole('button', { name: 'Un-approve to bill again' }).click(); await p.waitForSelector('[role=dialog] >> text=Un-approve these hours?') } },
    ] },
  { name: 'job-hourly', path: '/dev-harness/job-hourly', ready: 'text=Billing', mock: async (p) => {
    await p.route('**/api/ops/jobs/*/hourly', (route) =>
      route.request().method() === 'PATCH'
        ? route.fulfill(json({ ...HARNESS_JOB_HOURLY, mode: 'time_materials', estimatedHours: 20, rateItemId: 'pb-labor', ok: true }))
        : route.fulfill(json(HARNESS_JOB_HOURLY)))
  },
    states: [
      { name: 'by-the-hour', run: async (p) => { await p.getByRole('button', { name: 'By the hour' }).click(); await p.waitForSelector('text=of 20 h estimated') } },
    ] },
  { name: 'company-logo', path: '/dev-harness/company-logo', ready: 'text=Logo for dark backgrounds (optional, e.g. all-white)', mock: async (p) => {
    await p.route('**/dev-harness-logo.svg', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#888"/></svg>' }))
    await p.route('**/api/admin/logo', (route) => route.fulfill(json({ success: true, logo_url: '/dev-harness-logo.svg' })))
  },
    states: [
      { name: 'svg-warning', run: async (p) => {
        await p.locator('#logo-upload-dark').setInputFiles({ name: 'white.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') })
        await p.waitForSelector("text=SVG logos won't appear on PDFs") } },
    ] },
  { name: 'hourly-settings', path: '/dev-harness/hourly-settings', ready: 'text=Hourly billing', mock: async (p) => {
    await p.route('**/api/admin/hourly-billing', (route) => route.fulfill(json({ ok: true, ...HARNESS_HOURLY_SETTINGS })))
  } },
  { name: 'crew-incentives-settings', path: '/dev-harness/crew-incentives-settings', ready: 'text=Visit done right', mock: async (p) => {
    await p.route('**/api/admin/crew-incentives', (route) => route.fulfill(json({ ok: true, ...HARNESS_CREW_INCENTIVES })))
  } },
  { name: 'crew-scoreboard', path: '/dev-harness/crew-scoreboard', ready: 'text=Crew bonuses this week' },
  { name: 'customer-invoices', path: '/dev-harness/customer-invoices', ready: 'text=INV-26-00012', mock: async (p) => {
    await p.route('**/api/customers/*/invoices', (route) => route.fulfill(json(HARNESS_CUSTOMER_INVOICES)))
    await p.route('**/api/customers/*/card', (route) => route.fulfill(json({ available: true, featureOn: true, card: { label: 'Visa •••• 4242', autopay: true, expired: false, expires: '12/30' } })))
    await p.route('**/api/invoices/*', (route) => route.fulfill(json({ success: true, invoice: { ...HARNESS_CUSTOMER_INVOICES.invoices[0], items: [], payments: [] } })))
    await p.route('**/api/customers/*/invoices/new', (route) => route.fulfill(json(HARNESS_NEW_INVOICE_OFFER)))
  },
    states: [
      { name: 'mark-paid', run: async (p) => { await p.getByRole('button', { name: 'Mark paid' }).first().click(); await p.waitForSelector('[role=dialog] >> text=Amount paid') } },
      { name: 'new-invoice', run: async (p) => { await p.getByRole('button', { name: 'New invoice' }).click(); await p.waitForSelector('[role=dialog] >> text=Make invoice'); await p.waitForSelector('[role=dialog] >> select >> visible=true') } },
      { name: 'new-invoice-sized-line', run: async (p) => {
        await p.getByRole('button', { name: 'New invoice' }).click()
        await p.waitForSelector('[role=dialog] >> select >> visible=true')
        await p.getByRole('dialog').getByLabel('Item').selectOption('mow')
        await p.getByRole('dialog').getByLabel('Size').selectOption('l')
        await p.getByRole('dialog').getByRole('button', { name: 'Add a line' }).click()
        await p.waitForSelector('[role=dialog] >> text=Line 2')
      } },
    ] },
  { name: 'all-invoices', path: '/dev-harness/all-invoices', ready: 'a:visible:has-text("INV-26-00012")', mock: async (p) => {
    await p.route(/\/api\/invoices(\?.*)?$/, (route) => route.fulfill(json(HARNESS_ALL_INVOICES)))
    await p.route('**/api/invoices/*', (route) => route.fulfill(json({ success: true, invoice: { ...HARNESS_CUSTOMER_INVOICES.invoices[0], items: [], payments: [] } })))
  },
    states: [
      { name: 'overdue-only', run: async (p) => { await openFilters(p); await p.getByLabel('Status').locator('visible=true').first().selectOption('overdue'); await p.waitForSelector('span:visible:has-text("10 days late")') } },
      { name: 'open-invoice', run: async (p) => { await p.locator('a[data-row-link]:visible').first().click(); await p.locator('div.fixed.inset-0').getByRole('button', { name: 'Close', exact: true }).first().waitFor() } },
    ] },
  // Visit feedback: one question per screen with "1 of 2"; a double tap on Next must not send; opened with nothing it goes to the list.
  { name: 'visit-feedback', path: '/dev-harness/visit-feedback?id=a1', ready: 'text=What happened?',
    mock: async (p) => {
      await p.route('**/api/appointments/a1', (route) => route.fulfill(json({ appointment: { id: 'a1', scheduled_for: '2026-11-10T15:00:00Z', duration_minutes: 60, address_text: '412 Oak Ridge Road, Concord NC 28025', status: 'scheduled', leads: { homeowner_name: 'Dana Whitfield', phone: '7045550123' } } })))
    },
    states: [
      { name: 'two-steps', run: async (p) => {
        let sent = 0
        await p.route('**/api/inspections/status', (route) => { sent++; return route.fulfill(json({ ok: true })) })
        await p.getByRole('button', { name: /^Said No/ }).click()
        await p.getByRole('button', { name: 'Next' }).dblclick()
        await p.waitForSelector('[data-testid=feedback-step] >> text=2 of 2')
        if (sent !== 0) throw new Error('a double tap on Next must not send the feedback')
        await p.waitForTimeout(700)
        await p.getByRole('button', { name: 'Submit feedback' }).click()
        await p.waitForSelector('text=Feedback Submitted!')
        if ((sent as number) !== 1) throw new Error(`sent once, got ${sent}`)
      } },
      { name: 'no-id', run: async (p) => {
        await p.route((u) => u.pathname === '/appointments', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><p>list</p>' }))
        await p.goto('/dev-harness/visit-feedback')
        await p.waitForURL((u) => u.pathname === '/appointments')
      } },
    ] },
  { name: 'close-feedback', path: '/dev-harness/close-feedback?opportunity_id=o1&scheduled_appointment_id=a1', ready: 'text=What happened?',
    mock: async (p) => {
      await p.route('**/api/close-appointments/context*', (route) => route.fulfill(json({ mode: 'legacy_scheduled', opportunity: { customer_name: 'Dana Whitfield', address_text: '412 Oak Ridge Road, Concord NC 28025' }, closer_name: 'Sam Closer', scheduled_appointment: { scheduled_for: '2026-11-10T15:00:00Z' } })))
      await p.route('**/api/close-appointments/context*book=1*', (route) => route.fulfill(json({ mode: 'book', can_book: true, closer_user_id: 'u1', duration_minutes: 60, notes: null, users: [{ id: 'u1', full_name: 'Sam Closer', has_calendar: true }], teams: [{ id: 't1', name: 'Concord sales' }], opportunity: { customer_name: 'Dana Whitfield', address_text: '412 Oak Ridge Road, Concord NC 28025' } })))
      await p.route('**/api/close-appointments/submit', (route) => route.fulfill(json({ success: true, needs_visit: true })))
      await p.route('**/api/canvass/availability*', (route) => route.fulfill(json({ timezone: 'America/New_York', slots: Array.from({ length: 12 }, (_, i) => ({ time: `2026-12-30T${String(9 + i).padStart(2, '0')}:00`, display: `${((8 + i) % 12) + 1}:00 ${i < 3 ? 'AM' : 'PM'}`, available: i !== 2 })) })))
    },
    states: [
      // Needs another visit: the answer goes first, then the one scheduler opens on the person who ran the visit.
      { name: 'another-visit', run: async (p) => {
        await p.getByRole('button', { name: /^Needs Another Visit/ }).click()
        await p.getByRole('button', { name: 'Next' }).click()
        await p.waitForTimeout(700)
        await p.getByRole('button', { name: 'Submit feedback' }).click()
        await p.getByRole('heading', { name: 'Book the next visit' }).waitFor()
        await p.getByRole('button', { name: 'Tomorrow' }).click()
        await p.getByRole('button', { name: '10:00 AM' }).click()
      } },
      { name: 'booked', run: async (p) => {
        let booked = 0
        await p.route('**/api/inspections/schedule-close', (route) => { booked++; return route.fulfill(json({ success: true })) })
        await p.goto('/dev-harness/close-feedback?opportunity_id=o1&scheduled_appointment_id=a1&book=1')
        await p.getByRole('button', { name: 'Tomorrow' }).click()
        await p.getByRole('button', { name: '10:00 AM' }).click()
        if (booked !== 0) throw new Error('picking a time books nothing')
        await p.getByRole('button', { name: 'Use this slot' }).dblclick()
        await p.waitForSelector('text=Visit booked')
        if ((booked as number) !== 1) throw new Error(`a double tap books once, got ${booked}`)
      } },
      { name: 'cannot-book', run: async (p) => {
        await p.route('**/api/close-appointments/context*book=1*', (route) => route.fulfill(json({ mode: 'book', can_book: false, users: [], teams: [], duration_minutes: 60, opportunity: { customer_name: 'Dana Whitfield', address_text: '412 Oak Ridge Road, Concord NC 28025' } })))
        await p.goto('/dev-harness/close-feedback?opportunity_id=o1&scheduled_appointment_id=a1&book=1')
        await p.waitForSelector('text=ask the office to book the next one')
      } },
    ] },
  { name: 'crew-day', path: '/dev-harness/crew-day', ready: 'text=Gate code 4421. Dog in back yard.',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      await p.route('**/api/crew/day/*/visits/*', (route) => route.fulfill(json({ ok: true })))
    },
    states: [
      // The office's arrival window and the Emergency badge on the open stop (Service trades, 2026-12-22).
      { name: 'arrival-emergency', run: async (p) => { await p.getByTestId('visit-arrive').first().waitFor(); await p.waitForSelector('[data-testid=emergency-badge] >> visible=true') } },
      { name: 'skip-undo', run: async (p) => { await p.getByRole('button', { name: 'Skip / Problem' }).first().click(); await p.getByRole('button', { name: 'Rain / weather' }).click(); await p.getByRole('button', { name: 'Undo' }).waitFor() } },
      // One stop open at a time: the later stop is "Up next" with no Start / Finish of its own.
      { name: 'next-stop-only', run: async (p) => {
        // Up next is one line (the next stop + how many more), closed, and opens in place with no Start / Finish inside.
        await p.getByTestId('up-next').first().waitFor()
        if (await p.getByTestId('up-next-list').evaluate((d) => (d as HTMLDetailsElement).open)) throw new Error('Up next starts as one line')
        await p.getByTestId('up-next-list').locator('summary').click()
        if ((await p.getByTestId('up-next-list').getByRole('button').count()) !== 0) throw new Error('an Up next stop must have no buttons')
        if ((await p.getByTestId('finish-job').count()) !== 1) throw new Error('exactly one Finish job (the next stop)')
      } },
      // Both ways to add photos on a visit: the camera ("Take photo", capture) and the library ("Choose photos", several at once). The sweep checks both are 44px+.
      { name: 'photo-buttons', run: async (p) => {
        await p.getByTestId('finish-job').click()
        await p.getByRole('button', { name: /^Take photo/ }).first().waitFor()
        await p.getByRole('button', { name: 'Choose photos' }).first().waitFor()
        const cam = await p.locator('input[data-testid="crew-photo-camera"]').first().evaluate((el) => ({ capture: (el as HTMLInputElement).getAttribute('capture'), multiple: (el as HTMLInputElement).multiple }))
        if (cam.capture !== 'environment') throw new Error(`camera input capture=${cam.capture}`)
        const lib = await p.locator('input[type=file][multiple]:not([capture])').first().evaluate((el) => (el as HTMLInputElement).accept)
        if (lib !== 'image/*') throw new Error(`library input accept=${lib}`)
      } },
      // Done opens the next stop (the step visit), whose Finish asks for its result.
      { name: 'done-next-opens', run: async (p) => { await p.getByTestId('finish-job').click(); await p.getByTestId('finish-done').click(); await p.waitForSelector('[data-testid=done-stop] >> text=Done'); await p.getByTestId('finish-job').click(); await p.waitForSelector('text=Needs a return trip') } },
      { name: 'skip-reasons', run: async (p) => { await p.getByRole('button', { name: 'Skip / Problem' }).first().click(); await p.waitForSelector('text=Why skip?') } },
    ] },
  { name: 'crew-day-note', path: '/dev-harness/crew-day-note', ready: 'text=Note from the office',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
    } },
  { name: 'crew-day-money', path: '/dev-harness/crew-day-money', ready: 'text=Customer owes $70.00',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      await p.route('**/api/crew/day/*/visits/*/checklist', (route) => route.fulfill(json({ ok: true })))
      await p.route('**/api/crew/day/*/visits/*/pay-link', (route) => route.fulfill(json({ url: 'https://pay.example.com/pay/harness-token' })))
      await p.route('**/api/crew/day/*/visits/*/collect', (route) => route.fulfill(json({ ok: true, money: { dueCents: 7000, pendingCents: 2000, canPayOnline: true } })))
      await p.route('**/api/crew/day/*/visits/*', (route) => route.fulfill(json({ ok: true })))
    },
    states: [
      { name: 'done-anyway', run: async (p) => { await p.getByTestId('finish-job').click(); await p.waitForSelector('text=Not checked: Blow off drive') } },
      { name: 'qr', run: async (p) => { await p.getByRole('button', { name: 'Show QR code' }).click(); await p.waitForSelector('text=Customer scans this to pay') } },
      { name: 'collect', run: async (p) => { await p.getByRole('button', { name: 'Collected cash / check' }).click(); await p.waitForSelector('text=Amount ($)') } },
    ] },
  { name: 'crew-day-on-the-way', path: '/dev-harness/crew-day-on-the-way', ready: 'text=Gate code 4421. Dog in back yard.',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      await p.route('**/api/crew/day/*/visits/*/on-the-way', (route) => route.fulfill(json({ ok: true, status: 'sent', message: 'Customer told you’re on the way' })))
    },
    states: [
      { name: 'told', run: async (p) => { await p.getByRole('button', { name: 'On my way' }).first().click(); await p.waitForSelector('text=Customer told you’re on the way') } },
    ] },
  { name: 'deal-inspection-step', path: '/dev-harness/deal-inspection', ready: 'text=Booked for Thu, Dec 4 at 9:00 AM',
    mock: async (p) => {
      await p.route('**/api/leads/scheduling-resources**', (route) => route.fulfill(json({ allowed: true, teams: [], users: [{ id: 'u1', full_name: 'Sam Closer' }], inspectionDurationMinutes: 60 })))
    },
    // Nothing booked: Schedule inspection is the primary button and Submit results stays beside it; booked: the time + Reschedule.
    states: [
      { name: 'schedule-opens', run: async (p) => {
        await p.getByRole('button', { name: 'Schedule inspection' }).first().click()
        await p.waitForSelector('text=Schedule inspection >> nth=1')
        if ((await p.getByRole('link', { name: /Reschedule inspection/ }).count()) !== 1) throw new Error('Reschedule link missing on the booked deal')
      } },
    ] },
  { name: 'new-lead-form', path: '/dev-harness/new-lead', ready: 'text=Service requested',
    mock: async (p) => {
      await p.route('**/api/leads/scheduling-resources**', (route) => route.fulfill(json({ closers: [], inspectionTypes: [] })))
      await p.route('**/api/leads', (route) => route.fulfill(json({ id: 'l1' })))
      await p.route('**/api/categories', (route) => route.fulfill(json({ categories: HARNESS_CATEGORIES })))
    },
    // The one-tap category picker (every chip is a 44px target; picking one is a radio, not a dropdown).
    states: [
      { name: 'category', run: async (p) => {
        await p.getByRole('button', { name: /More details/ }).click()
        await p.getByRole('radio', { name: 'Commercial' }).click()
        if ((await p.getByRole('radio', { name: /Commercial/ }).getAttribute('aria-checked')) !== 'true') throw new Error('Commercial not selected')
        if ((await p.getByRole('radio', { name: 'Not set' }).getAttribute('aria-checked')) !== 'false') throw new Error('Not set still selected')
      } },
    ] },
  { name: 'lead-routing-settings', path: '/dev-harness/lead-routing-settings', ready: 'text=Who gets new leads',
    mock: async (p) => {
      await p.route('**/api/admin/lead-routing', (route) => route.fulfill(json({ ok: true })))
    },
    states: [
      { name: 'by-category', run: async (p) => { await p.getByRole('radio', { name: /By category/ }).first().click(); await p.getByRole('button', { name: 'Add a category' }).click(); await p.waitForSelector('text=Remove this category') } },
      { name: 'rotate', run: async (p) => { await p.getByRole('radio', { name: /Take turns/ }).first().click(); await p.waitForSelector('text=Who takes turns') } },
      { name: 'dirty', run: async (p) => { await p.getByRole('switch').click(); await p.waitForSelector('text=Save changes') } },
    ] },
  { name: 'customer-messages-settings', path: '/dev-harness/customer-messages-settings', ready: 'text=Visit reminder',
    mock: async (p) => {
      await p.route('**/api/admin/customer-messages', (route) => route.fulfill(json({ ok: true })))
    },
    states: [
      { name: 'preview', run: async (p) => { await p.getByRole('button', { name: 'See the email' }).first().click(); await p.waitForSelector('[role=dialog] >> text=Subject:') } },
      { name: 'timing-dirty', run: async (p) => { await p.getByPlaceholder('between 8 AM and 5 PM').fill('8 to 5'); await p.waitForSelector('text=Save changes') } },
    ] },
  { name: 'texting-settings', path: '/dev-harness/texting-settings', ready: 'text=Submit for registration',
    mock: async (p) => {
      await p.route('**/api/admin/texting', (route) => route.fulfill(json({
        companyName: 'Harness Roofing & Exteriors', number: { e164: '+18505550199', display: '(850) 555-0199', kind: 'local', source: 'manual' },
        status: 'active', statusText: 'Ready to text', notReady: null, rejectionReason: null, dailyCap: 300, blockers: [],
        registration: { fields: [{ key: 'legalName', label: 'Legal business name', required: true, help: 'As on your tax papers', max: 120 }, { key: 'ein', label: 'EIN', required: true, help: 'Nine digits', max: 20 }], values: { legalName: 'Harness Roofing LLC', ein: '**-***1234' }, missing: [] },
        submit: { enabled: false, note: 'Submitting from here isn’t available yet. Register your number with the carrier directly, then enter it above.' },
        usage: { thisMonth: { out: { texts: 12, segments: 14, costMicros: 98000 }, in: { texts: 5, segments: 5, costMicros: 15000 }, cost: '$0.11' }, lastMonth: { out: { texts: 0, segments: 0, costMicros: 0 }, in: { texts: 0, segments: 0, costMicros: 0 }, cost: '$0.00' }, thisMonthLabel: '2026-11', lastMonthLabel: '2026-10' },
        consent: { version: 'v1-2026-11', text: 'I agree to get text messages from Harness Roofing about my service.' },
        inbox: [{ id: 'i1', from: '(850) 555-0777', body: 'Hi, do you do gutters? I got your number from a neighbor.', kind: 'message', at: '2026-11-11T15:00:00Z' }],
      })))
    } },
  { name: 'text-customer-dialog', path: '/dev-harness/text-customer', ready: 'text=Text the customer',
    mock: async (p) => {
      await p.route('**/api/threads/d1/texting', (route) => route.fulfill(json({ enabled: true, lastCameBy: null, status: { state: 'ready', phone: '+18505550100', masked: '(850) ***-0100', via: 'consent', name: 'Jane Smith' } })))
    } },
  { name: 'customer-messages-card', path: '/dev-harness/customer-messages-card', ready: 'text=Automatic emails' },
  { name: 'crew-day-clock', path: '/dev-harness/crew-day-clock', ready: 'text=Start day',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      // Stateful like the server: after a clock-in tap the re-read shows the crew clocked in at stop 1.
      let clockedIn = false
      await p.route('**/api/crew/day/*/clock', (route) => {
        if (route.request().method() !== 'GET') { clockedIn = true; return route.fulfill(json({ ok: true, done: 3 })) }
        return route.fulfill(json(clockedIn ? HARNESS_CLOCK_STATE_IN : HARNESS_CLOCK_STATE))
      })
    },
    states: [
      { name: 'clocked-in', run: async (p) => { await p.getByTestId('start-job').click(); await p.getByTestId('job-timer').waitFor(); await p.getByTestId('finish-job').waitFor() } },
      { name: 'finish-question', run: async (p) => { await p.waitForSelector('text=What time did Dee Crew finish') } },
    ] },
  { name: 'crew-day-clocked-in', path: '/dev-harness/crew-day-clocked-in', ready: '[data-testid=job-timer]',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      // Stateful like the server: the re-read after a Pause tap drains must show the crew paused, or it wipes the optimistic
      // "Back from pause" before the check sees it (a race a fast runner loses).
      let paused: boolean | null = null
      await p.route('**/api/crew/day/*/clock', (route) => {
        if (route.request().method() !== 'GET') {
          const action = (route.request().postDataJSON() as { action?: string } | null)?.action
          if (action === 'break_start') paused = true
          if (action === 'break_end') paused = false
          return route.fulfill(json({ ok: true, done: 3 }))
        }
        return route.fulfill(json(paused ? { ...HARNESS_CLOCK_STATE_IN, people: HARNESS_CLOCK_STATE_IN.people.map((x) => (x.open ? { ...x, onBreak: true } : x)) } : HARNESS_CLOCK_STATE_IN))
      })
      await p.route('**/api/crew/day/*/visits/*', (route) => route.fulfill(json({ ok: true })))
    },
    states: [
      { name: 'cant-finish', run: async (p) => { await p.getByRole('button', { name: 'Can’t finish' }).click(); await p.getByRole('button', { name: 'Not enough material' }).waitFor() } },
      { name: 'pause', run: async (p) => { await p.getByRole('button', { name: 'Pause', exact: true }).click(); await p.waitForSelector('text=Back from pause') } },
    ] },
  { name: 'crew-day-shift', path: '/dev-harness/crew-day-shift', ready: 'text=End day',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      // Stateful like the server: after the Break tap the re-read shows both on break.
      let onBreak = false
      await p.route('**/api/crew/day/*/clock', (route) => {
        if (route.request().method() !== 'GET') { onBreak = true; return route.fulfill(json({ ok: true, done: 2 })) }
        return route.fulfill(json(onBreak ? { ...HARNESS_CLOCK_STATE_DAY, people: HARNESS_CLOCK_STATE_DAY.people.map((x) => (x.shift ? { ...x, onBreak: true } : x)) } : HARNESS_CLOCK_STATE_DAY))
      })
      await p.route('**/api/crew/day/*/visits/*', (route) => route.fulfill(json({ ok: true })))
    },
    states: [
      { name: 'end-day-confirm', run: async (p) => { await p.getByRole('button', { name: 'End day', exact: true }).click(); await p.waitForSelector('text=End the day for everyone on the clock?') } },
      { name: 'break', run: async (p) => { await p.getByRole('button', { name: 'Break', exact: true }).click(); await p.waitForSelector('text=Back from break') } },
    ] },
  { name: 'crew-day-start-day', path: '/dev-harness/crew-day-clock', ready: 'text=Start day',
    // Stateful like the server: after Start day, the re-read shows the day running (else a re-read races the optimistic view: flaky).
    mock: async (p) => {
      let started = false
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      await p.route('**/api/crew/day/*/clock', (route) => {
        if (route.request().method() !== 'GET') { started = true; return route.fulfill(json({ ok: true, done: 3 })) }
        return route.fulfill(json(started ? HARNESS_CLOCK_STATE_DAY : HARNESS_CLOCK_STATE))
      })
    },
    states: [
      { name: 'change-crew', run: async (p) => { await p.getByRole('button', { name: 'Change' }).click(); await p.getByRole('button', { name: /Tony Crew/ }).first().click(); await p.waitForSelector('text=Marcus Lead, Dee Crew'); await p.getByText('Who’s working today?').waitFor() } },
      { name: 'started', run: async (p) => { await p.getByRole('button', { name: 'Start day', exact: true }).click(); await p.getByTestId('start-job').waitFor(); if (await p.getByRole('button', { name: 'Start day', exact: true }).count()) throw new Error('the day is started') } },
    ] },
  { name: 'my-day-clock', path: '/dev-harness/my-day-clock', ready: 'text=End day',
    mock: async (p) => {
      await p.route('**/api/time/clock', (route) => route.fulfill(route.request().method() === 'GET' ? json(HARNESS_CLOCK_STATE_DAY_LATE) : json({ ok: true, done: 2 })))
    },
    states: [{ name: 'late-reminder', run: async (p) => { await p.waitForSelector('text=Clock still on since') } }] },
  { name: 'my-day-member-readonly', path: '/dev-harness/my-day-clock', ready: 'text=Your crew lead clocks the crew in and out.',
    mock: async (p) => {
      await p.route('**/api/time/clock', (route) => route.fulfill(route.request().method() === 'GET' ? json(HARNESS_CLOCK_STATE_MEMBER) : json({ ok: false, error: 'Your crew lead clocks the crew in.' }, 403)))
    },
    states: [{ name: 'no-buttons', run: async (p) => { await p.waitForSelector('text=Day started by Marcus Lead'); if ((await p.getByRole('button', { name: /Start day|End day|Break/ }).count()) > 0) throw new Error('a crew member must not see clock buttons') } }] },
  { name: 'crew-day-project', path: '/dev-harness/crew-day-project', ready: '[data-testid=up-next]',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      await p.route('**/api/crew/day/*/clock', (route) => route.fulfill(route.request().method() === 'GET' ? json(HARNESS_CLOCK_STATE) : json({ ok: true, done: 3 })))
    },
    states: [
      // Visits come first in route order; the grading stop waits in Up next (day 2 of 2).
      { name: 'project-up-next', run: async (p) => {
        // One line first (the next stop + how many more), closed; opened, it lists the grading stop with no Start of its own.
        const list = p.getByTestId('up-next-list')
        await list.locator('summary').getByText('Up next:').waitFor()
        if (await list.evaluate((d) => (d as HTMLDetailsElement).open)) throw new Error('Up next starts as one line')
        await list.locator('summary').click()
        await list.locator('li').filter({ hasText: 'Lot 14 · Oak Ridge' }).first().waitFor()
        if ((await list.locator('li').count()) < 1) throw new Error('the opened list shows the stops')
        if ((await list.getByRole('button').count()) !== 0) throw new Error('Up next has no Start')
      } },
    ] },
  // A builder's lot stop for a crew lead: Pallets used, Extra items (search + steppers), Required after photos (2 of 4), Done refused.
  // Primary crew buttons must be 48px+ (gloves, one hand); the generic sweep adds no sideways scroll, 44px targets and 16px inputs.
  { name: 'crew-day-lot', path: '/dev-harness/crew-day-lot', ready: '[data-testid=finish-job]',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      await p.route('**/api/crew/day/*/pallets', (route) => route.fulfill(json({ ok: true })))
      await p.route('**/api/crew/day/*/lot-items', (route) => route.fulfill(json({ ok: true, id: 'l2' })))
    },
    states: [
      { name: 'big-buttons', run: async (p) => {
        // Extra items are one row until tapped; with Finish open they are out of the way.
        await p.getByTestId('lot-extras').click()
        const add = await p.getByTestId('lot-add-item').boundingBox()
        if (!add || add.height < 48) throw new Error(`+ Add item is ${add?.height}px tall`)
        await p.getByTestId('finish-job').click()
        if (await p.getByTestId('lot-add-items').isVisible()) throw new Error('extras hide while Finish is open')
        for (const name of ['Used all', 'Take Left photo', 'Take Right photo', 'Done']) {
          const b = await p.getByRole('button', { name: new RegExp(`^${name.replace('+', '\\+')}`) }).first().boundingBox()
          if (!b || b.height < 48) throw new Error(`${name} is ${b?.height}px tall (crew buttons need 48px+)`)
        }
        const done = await p.getByTestId('finish-done').boundingBox()
        if (!done || done.width < 260) throw new Error(`Done should fill the Finish sheet, is ${done?.width}px`)
      } },
      { name: 'pallets-entry', run: async (p) => {
        await p.getByTestId('finish-job').click()
        const inp = p.getByLabel('Pallets used', { exact: true })
        if ((await inp.getAttribute('inputmode')) !== 'decimal') throw new Error('pallets input needs the number keypad')
        await p.getByRole('button', { name: 'Used all 10' }).click()
        if ((await inp.inputValue()) !== '10') throw new Error('Used all should fill the scope count')
      } },
      { name: 'add-item-search', run: async (p) => {
        await p.getByTestId('lot-extras').click(); await p.getByRole('button', { name: '+ Add item' }).click()
        await p.getByLabel('Find an item').fill('pine'); await p.getByRole('button', { name: /Pine straw bale/ }).waitFor()
      } },
      { name: 'add-item-steppers', run: async (p) => {
        await p.getByTestId('lot-extras').click(); await p.getByRole('button', { name: '+ Add item' }).click(); await p.getByRole('button', { name: /Pine straw bale/ }).click()
        const q = p.getByLabel('Quantity')
        if ((await q.getAttribute('inputmode')) !== 'decimal') throw new Error('part amounts (2.5 bales) need the decimal keypad')
        await p.getByRole('button', { name: 'More', exact: true }).click()
        if ((await q.inputValue()) !== '2') throw new Error('+ stepper did not add one')
        const add = await p.getByRole('button', { name: 'Add item', exact: true }).boundingBox()
        if (!add || add.height < 48) throw new Error(`Add item is ${add?.height}px tall`)
      } },
      { name: 'done-refused', run: async (p) => { await p.getByTestId('finish-job').click(); await p.getByTestId('finish-done').click({ force: true }); await p.waitForSelector('[role=alert] >> text=photos first') } },
    ] },
  { name: 'job-labor-flags', path: '/dev-harness/job-labor-flags', ready: '[data-testid=job-labor-flags]',
    mock: async (p) => {
      await p.route('**/api/ops/jobs/*/labor', (route) => route.fulfill(json({ ready: true, people: [{ name: 'Marcus Lead', hours: 1.2, days: 1, onClockNow: false }, { name: 'Dee Crew', hours: 1.2, days: 1, onClockNow: false }], crewHours: 2.4, onSiteHours: 1.2, crewSize: 2, days: 1, openClocks: 0, workTypes: [], crew: 'Green Team', estimate: { hours: null, source: null, linesWithoutHours: 0 }, overHours: null, pallets: { sold: 10, used: 10 }, hoursPerPallet: 0.24, money: null,
        flags: ['Started away from the lot · Thu, Dec 17, 8:12 AM · 1.4 km away · Marcus Lead, Dee Crew', 'Finished fast: 0.24 crew hours per scope pallet vs the company’s 0.9 — check the work'] })))
    } },
  { name: 'after-photos-settings', path: '/dev-harness/after-photos-settings', ready: 'text=Flag job starts away from the lot',
    mock: async (p) => { await p.route('**/api/admin/after-photos', (route) => route.fulfill(json({ lot: true, visits: false, startAway: true, companyDefault: true }))) } },
  // The crew day flow (2026-12-19): Start day done, Load list with pallets loaded, Lots 14 + 15 side by side under ONE Start job, Lot 3
  // (another development) waiting in Up next with no Start. Start sends one shared clock-in; Done on a lot moves the clock to the other.
  { name: 'crew-day-flow', path: '/dev-harness/crew-day-flow', ready: '[data-testid=side-by-side]',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      // Stateful like the server: after the clock-in the re-read shows the crew on Lots 14 + 15.
      let inAt = false
      await p.route('**/api/crew/day/*/clock', (route) => {
        if (route.request().method() !== 'GET') { inAt = true; return route.fulfill(json({ ok: true, done: 3 })) }
        return route.fulfill(json(inAt ? HARNESS_CLOCK_STATE_FLOW_IN : HARNESS_CLOCK_STATE_FLOW))
      })
    },
    states: [
      { name: 'load-list', run: async (p) => {
        // One line until tapped (it opens in place).
        await p.getByTestId('load-list').getByRole('button', { expanded: false }).click()
        const t = await p.getByTestId('load-list').innerText()
        if (!/Sod pallet - Zoysia\s+18/.test(t) || !/Sod pallet - Bermuda\s+12/.test(t)) throw new Error(`load list should total by item: ${t}`)
        if (/\$/.test(t)) throw new Error('no money on the load list')
        if ((await p.getByLabel('Pallets loaded on truck').inputValue()) !== '30') throw new Error('pallets loaded not shown')
      } },
      { name: 'side-by-side-start', run: async (p) => {
        const sent: Array<Record<string, unknown>> = []
        p.on('request', (r) => { if (r.url().includes('/clock') && r.method() === 'POST') sent.push(JSON.parse(r.postData() || '{}')) })
        if ((await p.getByTestId('start-job').count()) !== 1) throw new Error('one Start job for the side-by-side lots')
        // Lot 3 (Pine Hill) waits in the one-line Up next list, and that list has no Start of its own.
        await p.getByTestId('up-next-list').locator('summary').click()
        await p.getByTestId('up-next-list').getByText('Pine Hill').first().waitFor()
        if ((await p.getByTestId('up-next-list').getByRole('button').count()) !== 0) throw new Error('Lot 3 (Pine Hill) must have no Start')
        await p.getByTestId('start-job').click()
        await p.waitForTimeout(800)
        const inTap = sent.find((b) => b.action === 'clock_in')
        if (!inTap || JSON.stringify(inTap.workOrderIds) !== JSON.stringify(['wo-lot-1', 'wo-lot-2'])) throw new Error(`side-by-side start should send both lots: ${JSON.stringify(sent)}`)
        await p.getByTestId('job-timer').first().waitFor()
      } },
      { name: 'end-day-summary', run: async (p) => { const t = await p.getByTestId('end-day-summary').innerText(); if (!/0 of 3 stops done/.test(t) || !/Pallets used 0 of 30 loaded · 30 left on the truck/.test(t) || !/Crew hours today: 6 h/.test(t)) throw new Error(t) } },
    ] },
  { name: 'crew-day-flow-running', path: '/dev-harness/crew-day-flow-running', ready: '[data-testid=job-timer]',
    mock: async (p) => {
      await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true })))
      await p.route('**/api/crew/day/*/clock', (route) => route.fulfill(route.request().method() === 'GET' ? json(HARNESS_CLOCK_STATE_FLOW_IN) : json({ ok: true, done: 3 })))
      await p.route('**/api/crew/day/*/pallets', (route) => route.fulfill(json({ ok: true })))
      await p.route('**/api/crew/day/*/stops/*/done', (route) => route.fulfill(json({ ok: true })))
      await p.route('**/api/crew/day/*/roll', (route) => route.fulfill(json({ ok: true, to: '2026-11-11', rolls: 1 })))
    },
    states: [
      // Done on Lot 14 (photos in): pallets saved, the stop done, and the clock moves to Lot 15 alone (re-split from now) — Done stops this lot's clock.
      { name: 'finish-done-moves-clock', run: async (p) => {
        const sent: Array<{ url: string; body: Record<string, unknown> }> = []
        p.on('request', (r) => { if (r.method() === 'POST') sent.push({ url: r.url(), body: JSON.parse(r.postData() || '{}') }) })
        await p.getByTestId('finish-job').first().click()
        await p.getByRole('button', { name: 'Used all 10' }).click()
        await p.getByTestId('finish-done').click()
        await p.waitForSelector('[data-testid=done-stop] >> text=Sod — Done')
        await p.waitForTimeout(800)
        const pal = sent.find((s) => s.url.includes('/pallets'))
        if (!pal || pal.body.used !== '10') throw new Error('pallets used not saved')
        if (!sent.some((s) => s.url.includes('/stops/wo-lot-1/done'))) throw new Error('lot done not sent')
        const moved = sent.find((s) => s.url.includes('/clock') && s.body.action === 'clock_in')
        if (!moved || moved.body.workOrderId !== 'wo-lot-2' || moved.body.workOrderIds) throw new Error(`clock should move to Lot 15 alone: ${JSON.stringify(sent.map((s) => s.body))}`)
      } },
      { name: 'cant-finish', run: async (p) => {
        await p.getByRole('button', { name: 'Can’t finish' }).first().click()
        await p.getByRole('button', { name: 'Weather' }).click()
        await p.getByLabel('Pallets laid so far').fill('4')
        const roll = p.waitForRequest((r) => r.url().includes('/roll') && r.method() === 'POST')
        await p.getByRole('button', { name: 'Send' }).click()
        const body = JSON.parse((await roll).postData() || '{}')
        if (body.reason !== 'weather' || body.problem?.kind !== 'cant_finish' || body.problem?.palletsSoFar !== '4') throw new Error(JSON.stringify(body))
        await p.waitForSelector('text=rolled to')
      } },
      // A failed roll (no signal / already moved) keeps the job open and its clock running: nothing reads Done, Send again retries.
      { name: 'cant-finish-roll-fails', run: async (p) => {
        await p.route('**/api/crew/day/*/roll', (route) => route.fulfill(json({ error: 'Already moved' }, 409)))
        const clockPosts: string[] = []
        p.on('request', (r) => { if (r.url().includes('/clock') && r.method() === 'POST') clockPosts.push(r.postData() || '') })
        await p.getByRole('button', { name: 'Can’t finish' }).first().click()
        await p.getByRole('button', { name: 'Weather' }).click()
        await p.getByRole('button', { name: 'Send' }).click()
        // The roll goes through the outbox: refused → listed with the server's words ("Ask the office"); the clock stop that rode after
        // it is not sent; the stop comes back with its clock running.
        await p.waitForSelector('[data-testid=crew-outbox-failed] >> text=Already moved')
        await p.waitForSelector('[data-testid=crew-outbox-failed] >> text=Ask the office')
        await p.waitForTimeout(500)
        if (clockPosts.length) throw new Error(`the clock must not stop when the roll fails: ${clockPosts.join(' ')}`)
        if ((await p.getByTestId('done-stop').count()) !== 0) throw new Error('nothing should read Done')
        await p.getByTestId('finish-job').first().waitFor()
      } },
      { name: 'end-day-open-job', run: async (p) => { await p.getByRole('button', { name: 'End day', exact: true }).click(); await p.waitForSelector('text=Lot 14 · Oak Ridge still open — finish or leave for tomorrow?') } },
    ] },
  // The same crew page in a company's skin (gold look on screen): passes the same sweep, and PRINTS black on white (no gradients, no controls).
  { name: 'crew-day-lot-themed', path: '/dev-harness/crew-day-lot-themed', ready: '[data-testid=finish-job]',
    mock: async (p) => { await p.route('**/api/crew/day/*/status', (route) => route.fulfill(json({ active: true }))) },
    states: [
      { name: 'skin-on', run: async (p) => {
        const look = await p.locator('main.crew-skin').getAttribute('data-look')
        if (look !== 'themed') throw new Error(`crew page should carry data-look=themed, has ${look}`)
        const img = await p.locator('.look-btn-primary:not([aria-disabled=true]):not(:disabled)').first().evaluate((el) => getComputedStyle(el).backgroundImage)
        if (!/gradient/.test(img)) throw new Error('primary crew button should have the gold gradient')
      } },
      { name: 'run-sheet', run: async (p) => {
        await p.getByRole('heading', { name: 'Read before you start' }).waitFor()
        const body = await p.getByTestId('crew-run-sheet').first().innerText()
        if (!/Septic line is 1 ft under grade/.test(body)) throw new Error('heads-up note missing')
        if (/\$|price|total/i.test(body)) throw new Error('a crew run sheet must never show money')
        const t = p.getByRole('button', { name: /^Work to do/ }); const tb = await t.boundingBox()
        if (!tb || tb.height < 48) throw new Error(`Work to do toggle is ${tb?.height}px tall`)
        // Running (no clock on this page): the work list is open; the notes sit above Finish job.
        await p.getByText('24 bales').first().waitFor()
        const a = await p.getByTestId('crew-heads-up').boundingBox(); const b = await p.getByTestId('finish-job').boundingBox()
        if (!a || !b || a.y > b.y) throw new Error('Read before you start must sit above the stop actions')
      } },
      { name: 'print-black-white', run: async (p) => {
        await p.emulateMedia({ media: 'print' })
        const bad = await p.evaluate(() => {
          const out: string[] = []
          document.querySelectorAll('main.crew-skin, main.crew-skin *').forEach((el) => {
            const cs = getComputedStyle(el)
            if (cs.display === 'none') return
            if (cs.backgroundImage !== 'none') out.push(`${el.tagName} bg-image`)
            const bg = cs.backgroundColor
            if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'rgb(255, 255, 255)') out.push(`${el.tagName} bg ${bg}`)
            if (cs.color !== 'rgb(0, 0, 0)') out.push(`${el.tagName} color ${cs.color}`)
          })
          return out.slice(0, 6)
        })
        if (bad.length) throw new Error(`print is not plain black on white: ${bad.join('; ')}`)
        if ((await p.locator('main.crew-skin button:visible').count()) > 0) throw new Error('buttons should not print')
        await p.emulateMedia({ media: 'screen' })
      } },
    ] },
  // A sub's per-job crew link shows the same "Read before you start" + Work to do (counts only), above the photo steps.
  { name: 'crew-capture-themed', path: '/dev-harness/crew-capture-themed', ready: 'text=Front of house',
    states: [{ name: 'run-sheet', run: async (p) => {
      await p.getByRole('heading', { name: 'Read before you start' }).waitFor()
      const t = await p.getByTestId('crew-run-sheet').innerText()
      if (/\$/.test(t)) throw new Error('no money on a crew run sheet')
      await p.getByRole('button', { name: /^Work to do/ }).click(); await p.getByText('24 bales').waitFor()
    } }] },
  { name: 'job-clock', path: '/dev-harness/job-clock', ready: 'text=My time',
    // Stateful like the server: after the tap, the re-read shows the person clocked in on this job.
    mock: async (p) => {
      let clockedIn = false
      await p.route('**/api/time/clock', (route) => {
        if (route.request().method() !== 'GET') { clockedIn = true; return route.fulfill(json({ ok: true, done: 1 })) }
        const st = clockedIn ? { ...HARNESS_JOB_CLOCK_SELF, people: HARNESS_JOB_CLOCK_SELF.people.map((x) => ({ ...x, open: { entryId: 'bbbbbbbb-0000-4000-8000-000000000099', workOrderId: null, jobId: 'dddddddd-0000-4000-8000-000000000001', startedAt: '2026-11-10T12:00:00.000Z' } })) } : HARNESS_JOB_CLOCK_SELF
        return route.fulfill(json(st))
      })
    },
    states: [{ name: 'clocked-in', run: async (p) => { await p.getByRole('button', { name: 'Clock in', exact: true }).click(); await p.waitForSelector('text=Clocked in here') } }] },
  { name: 'time-week', path: '/dev-harness/time-week', ready: 'text=Dee Crew',
    mock: async (p) => {
      await p.route('**/api/admin/time/settings', (route) => route.fulfill(json({ settings: { autoCloseHours: 12, captureLocation: false, overtimeAfterHours: 40, breakWarningAfterHours: 6 } })))
      await p.route(/\/api\/admin\/time\/[0-9a-f-]{36}$/, (route) => route.fulfill(json({ history: [{ action: 'auto_closed', by: 'System', at: '2026-11-10T10:30:00.000Z', reason: null, changes: [{ field: 'ended_at', label: 'End', old: null, new: '2026-11-09T17:30:00.000Z' }] }] })))
    },
    states: [
      { name: 'ticker', run: async (p) => {
        // Four tiles of the pay week on screen (no change line: an open pay week is not an equal period); two open a subset (?show=).
        await p.waitForSelector('text=Paid hours >> visible=true')
        const hrefs = await p.locator('section[aria-label="Time at a glance"] a').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
        if (hrefs.length !== 2 || !hrefs.every((h) => h && h.startsWith('/admin/time?show='))) throw new Error(`time tiles should open a subset: ${hrefs.join(' ')}`)
      } },
      { name: 'edit-sheet', run: async (p) => { await p.getByRole('button', { name: /Forgot to clock out/ }).first().click(); await p.waitForSelector('[role=dialog] >> text=Why? (required)') } },
      { name: 'add-sheet', run: async (p) => { await p.getByRole('button', { name: '+ Add time', exact: true }).click(); await p.waitForSelector('[role=dialog] >> text=Why? (required)') } },
    ] },
  { name: 'install-account', path: '/dev-harness/install-account', ready: 'text=Crews share their calendar with',
    mock: async (p) => {
      await p.route('**/api/admin/subs/install-account', (route) => route.fulfill(json({
        canChange: true,
        current: { userId: 'u1', name: 'Dee Owner', provider: 'microsoft', accountEmail: 'dee@example.com', shareEmail: 'dee@example.com' },
        currentProblem: null,
        options: [
          { userId: 'u1', name: 'Dee Owner', provider: 'microsoft', accountEmail: 'dee@example.com', shareEmail: 'dee@example.com' },
          { userId: 'u2', name: 'Sam Office', provider: 'google', accountEmail: null, shareEmail: 'sam@example.com' },
        ],
      })))
    } },
  { name: 'crew-time-setup', path: '/dev-harness/crew-time-setup', ready: 'text=Crew lead ✓',
    mock: async (p) => { await p.route('**/api/admin/subs/*/crew', (route) => route.fulfill(json(HARNESS_CREW_SETUP))) } },
  { name: 'plan-templates', path: '/dev-harness/plan-templates', ready: 'text=Roof & gutter care', mock: async (p) => {
    await p.route('**/api/admin/service-plan-templates', (route) => route.fulfill(json(HARNESS_PLAN_TEMPLATES)))
    await p.route('**/api/admin/service-plan-templates/*', (route) => route.fulfill(json(HARNESS_TEMPLATE_DETAIL)))
    await p.route('**/api/admin/service-plan-templates/*/apply', (route) => route.fulfill(json({ ok: true, plans: 4, effect: { removed: 8, added: 8, updated: 4 }, needsPriceCheck: [], summary: '4 plans: 8 upcoming visits removed, 8 added, 4 updated.' })))
  },
    states: [
      { name: 'editor', run: async (p) => { await p.getByRole('button', { name: 'Edit' }).nth(1).click(); await p.waitForSelector('[role=dialog] >> text=After each visit') } },
      { name: 'push-preview', run: async (p) => { await p.getByRole('button', { name: 'Plans & history' }).first().click(); await p.waitForSelector('text=New prices start on (optional)'); await p.getByRole('button', { name: /Update plans/ }).click(); await p.waitForSelector('text=4 plans: 8 upcoming visits removed') } },
    ] },
  { name: 'connect-ai', path: '/dev-harness/connect-ai', ready: 'text=Connect your AI' },
  // One-tap approve page (2026-12-18): big Approve in the thumb bar, then Saved with a way back to the AI app.
  { name: 'ai-change-review', path: '/dev-harness/ai-change', ready: 'text=Approve this change?',
    mock: async (p) => { await p.route('**/api/ai-changes/*', (route) => route.fulfill(json({ ok: true, status: 'saved', summary: 'Note added to Smith, John.', records: [{ label: 'Open Smith, John', path: '/customers/1' }] }))) },
    states: [{ name: 'saved', run: async (p) => { await p.getByRole('button', { name: 'Approve' }).click(); await p.waitForSelector('text=You can go back to Claude now.') } }] },
  // A price list of 23 in one batch: nothing starts ticked, Select all is under the list, one Approve.
  { name: 'ai-changes-batch', path: '/dev-harness/ai-changes-batch?look=pearl_sage', ready: 'text=Changes to approve',
    mock: async (p) => { await p.route('**/api/ai-changes/batch', (route) => { const ids = (route.request().postDataJSON() as { ids: string[] }).ids; return route.fulfill(json({ ok: true, results: ids.map((id) => ({ id, ok: true, status: 'saved', records: [{ label: 'Open the price book', path: '/admin/pricing?tab=price-book' }] })) })) }) },
    states: [
      { name: 'all-ticked', run: async (p) => { if (await p.getByRole('button', { name: /^Approve/ }).count()) throw new Error('something starts ticked'); await p.getByLabel('Select all 23').check(); await p.getByRole('button', { name: 'Approve 23' }).waitFor() } },
      { name: 'saved', run: async (p) => { await p.getByLabel('Select all 23').check(); await p.getByRole('button', { name: 'Approve 23' }).click(); await p.waitForSelector('text=23 saved') } },
    ] },
  { name: 'settings-hub', path: '/dev-harness/settings-hub', ready: 'text=People & access',
    states: [{ name: 'searching', run: async (p) => { await p.getByRole('searchbox').fill('commission'); await p.waitForTimeout(200) } }] },
  // Tickers on top (with the vs-last-week change), then the one ranked Needs you list.
  { name: 'today-queues', path: '/dev-harness/today', ready: 'text=things need you' },
  // Today: greeting and Quick create, the day clock for people who clock in, Needs you, today's schedule; an empty day; a new company.
  { name: 'today-home', path: '/dev-harness/today-owner', ready: 'text=Quick create',
    states: [{ name: 'quick-create-open', run: async (p) => { await p.getByRole('button', { name: '+ Quick create' }).click(); await p.getByRole('link', { name: 'New lead' }).waitFor() } }] },
  { name: 'today-clear', path: '/dev-harness/today-clear', ready: 'text=You’re all caught up' },
  { name: 'today-crew-clock', path: '/dev-harness/today-crew', ready: 'text=Start day',
    mock: async (p) => { await p.route('**/api/time/clock', (route) => route.fulfill(json(HARNESS_CLOCK_STATE))) },
    // Even with the clock's "when did they finish?" question showing (compact on Today).
    states: [{ name: 'start-day-on-first-screen', run: async (p) => {
      await p.evaluate(() => window.scrollTo(0, 0))
      const bar = await p.locator('nav[aria-label="Main"]').last().boundingBox()
      const start = await p.getByRole('button', { name: /^Start day/ }).first().boundingBox()
      if (!start) throw new Error('no Start day')
      if (start.height < 44 || (bar && bar.y > 0 && start.y + start.height > bar.y)) throw new Error(`Start day is not on the first screen (${start.y}+${start.height})`)
    } }] },
  { name: 'today-first-screen', path: '/dev-harness/today-owner', ready: 'text=Quick create',
    states: [{ name: 'needs-you-on-first-screen', run: async (p) => {
      await p.evaluate(() => window.scrollTo(0, 0))
      const bar = await p.locator('nav[aria-label="Main"]').last().boundingBox()
      const first = await p.locator('[data-needs-row]').first().boundingBox()
      const create = await p.getByRole('button', { name: '+ Quick create' }).boundingBox()
      if (!bar || !first || !create) throw new Error('bar, first row or Quick create missing')
      if (first.y > bar.y - 24) throw new Error(`no Needs you row on the first screen (row at ${first.y}, bar at ${bar.y})`)
      if (create.y + create.height > bar.y) throw new Error('Quick create is not on the first screen')
      if ((await p.locator('[data-needs-row]').count()) !== 5) throw new Error('five rows before See all')
      // A tall phone (Pixel 7) shows four of them at once.
      const fourth = await p.locator('[data-needs-row]').nth(3).boundingBox()
      if ((p.viewportSize()?.height ?? 0) >= 800 && (!fourth || fourth.y + fourth.height > bar.y)) throw new Error(`fewer than four rows on a tall phone (fourth ends ${fourth ? fourth.y + fourth.height : '?'}, bar at ${bar.y})`)
      await p.getByRole('button', { name: /See all \(\d+\)/ }).click()
    } }] },
  { name: 'today-empty', path: '/dev-harness/today-empty', ready: 'text=Get set up' },
  { name: 'dashboard-home-empty', path: '/dev-harness/dashboard-home-empty', ready: '[data-empty-start]' },
  { name: 'ui-kit', path: '/dev-harness/ui-kit', ready: 'text=Pay this week',
    states: [{ name: 'sheet-open', run: async (p) => { await p.getByRole('button', { name: 'Open sheet' }).click(); await p.waitForSelector('text=Save this view') } }] },
  { name: 'page-shell', path: '/dev-harness/page-shell', ready: 'text=Last row',
    states: [{ name: 'bottom-bar-clears-last-row', run: async (p) => {
      await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      const [bar, last] = await Promise.all([p.getByTestId('page-bottom-bar').boundingBox(), p.getByTestId('last-row').boundingBox()])
      if (!bar || !last) throw new Error('bar or last row missing')
      if (last.y + last.height > bar.y + 1) throw new Error(`the bottom bar covers the last row (${last.y + last.height} > ${bar.y})`)
    } }] },
  { name: 'page-header', path: '/dev-harness/page-header', ready: 'text=Mark done' },
  { name: 'stat-tiles', path: '/dev-harness/stat-tiles', ready: 'text=$1,234,567.89',
    states: [{ name: 'ticker-arrows', run: async (p) => {
      const t = await p.getByTestId('ticker-change').allTextContents()
      if (!t[0].includes('▲') || !t[0].includes('12% vs last week')) throw new Error(`billed ticker says "${t[0]}"`)
      if (!t[1].includes('▲') || !t[1].includes('33% vs last week')) throw new Error(`late-invoices ticker says "${t[1]}"`)
      const colors = await p.getByTestId('ticker-change').evaluateAll((els) => els.map((e) => getComputedStyle(e).color))
      if (colors[0] === colors[1]) throw new Error('good up and bad up must not share a color')
    } }, { name: 'two-across', run: async (p) => {
      const xs = await p.locator('main .grid > *').evaluateAll((els) => els.slice(0, 2).map((e) => Math.round(e.getBoundingClientRect().top)))
      if (xs[0] !== xs[1]) throw new Error('the first two tiles are not on the same row')
    } }] },
  { name: 'default-plans-card', path: '/dev-harness/default-plans', ready: 'text=Default pay plan by role' },
  { name: 'support-access-card', path: '/dev-harness/support-access', ready: 'text=What support did in your company',
    mock: async (p) => {
      await p.route('**/api/admin/support-access', (route) => route.fulfill(json({
        always: false,
        active: { grantedAt: '2026-11-16T14:00:00Z', expiresAt: '2026-11-23T14:00:00Z' },
        durations: [{ key: 'day', label: '1 day' }, { key: 'week', label: '1 week' }, { key: 'month', label: '1 month' }, { key: 'year', label: '1 year' }],
        log: [
          { id: 3, at: '2026-11-16T15:30:00Z', event: 'write', level: 'full', staff: 'Sam Support', actingAs: 'Olive Owner', detail: { method: 'POST', route: '/api/ops/jobs/9f2c/cancel' } },
          { id: 2, at: '2026-11-16T15:10:00Z', event: 'upgrade', level: 'full', staff: 'Sam Support', actingAs: 'Olive Owner', detail: {} },
          { id: 1, at: '2026-11-16T15:00:00Z', event: 'enter', level: 'view', staff: 'Sam Support', actingAs: 'Olive Owner', detail: {} },
        ],
      })))
    } },
  { name: 'support-banner', path: '/dev-harness/support-banner', ready: 'text=Support access — viewing Summit Lawn Care as Olive Owner (view only).' },
  { name: 'project-budget-selections', path: '/dev-harness/project-tools-money', ready: 'text=Kitchen faucet',
    mock: async (p) => {
      await p.route('**/api/ops/jobs/*/budget', (route) => route.fulfill(json(HARNESS_BUDGET)))
      await p.route('**/api/ops/jobs/*/selections', (route) => route.fulfill(json(HARNESS_SELECTIONS)))
    },
    states: [
      { name: 'edit-budget', run: async (p) => { await p.getByRole('button', { name: 'Budget for Permit' }).click(); await p.waitForSelector('text=Save') } },
      { name: 'add-cost', run: async (p) => { await p.getByRole('button', { name: '+ Add a cost' }).click(); await p.waitForSelector('text=Cost code') } },
      { name: 'budget-history', run: async (p) => { await p.getByRole('button', { name: /budget changes/ }).click(); await p.waitForSelector('text=Added the retaining wall') } },
      { name: 'add-selection', run: async (p) => { await p.getByRole('button', { name: '+ Add a selection' }).click(); await p.waitForSelector('text=Options (name and price)') } },
      { name: 'choose-for-them', run: async (p) => { await p.getByRole('button', { name: 'Choose for them' }).first().click(); await p.waitForSelector('text=Matte black') } },
    ] },
  { name: 'project-schedule-daily-log', path: '/dev-harness/project-tools-crews', ready: 'text=Framing',
    mock: async (p) => {
      await p.route('**/api/ops/jobs/*/schedule', (route) => route.fulfill(json(HARNESS_SCHEDULE)))
      await p.route('**/api/ops/jobs/*/daily-logs', (route) => route.fulfill(json(HARNESS_DAILY_LOGS)))
    },
    states: [
      { name: 'stage-open', run: async (p) => { await p.getByRole('button', { name: /Foundation, Nov 23/ }).click(); await p.waitForSelector('text=Starts after') } },
      { name: 'log-open', run: async (p) => { await p.getByRole('button', { name: 'Add today’s update' }).click(); await p.waitForSelector('text=or drop photos here') } },
    ] },
  { name: 'project-schedule-empty', path: '/dev-harness/project-tools-crews', ready: 'text=Build the schedule',
    mock: async (p) => {
      await p.route('**/api/ops/jobs/*/schedule', (route) => route.fulfill(json(HARNESS_SCHEDULE_EMPTY)))
      await p.route('**/api/ops/jobs/*/daily-logs', (route) => route.fulfill(json({ ready: true, logs: [] })))
    } },
  { name: 'customer-selection', path: '/dev-harness/selection-customer', ready: 'text=Brushed nickel',
    mock: async (p) => { await p.route('**/api/public/selections/*', (route) => route.fulfill(json({ ok: true, state: 'needs_signature', signingUrl: '/dev-harness/selection-customer?signed=1' }))) },
    states: [
      { name: 'over-allowance', run: async (p) => { await p.getByRole('radio', { name: /Matte black/ }).click(); await p.waitForSelector('text=difference is added to your contract') } },
      { name: 'within-allowance', run: async (p) => { await p.getByRole('radio', { name: /Brushed nickel/ }).click(); await p.waitForSelector('text=under your allowance') } },
    ] },
  { name: 'crew-daily-log', path: '/dev-harness/crew-daily-log', ready: 'text=Progress updates',
    states: [{ name: 'log-open', run: async (p) => { await p.getByRole('button', { name: 'Add today’s update' }).click(); await p.waitForSelector('text=or drop photos here') } }] },
  { name: 'my-pay', path: '/dev-harness/my-pay', ready: 'text=My pay',
    states: [
      { name: 'line-open', run: async (p) => { await p.getByRole('button', { name: /26-0141/ }).click(); await p.waitForSelector("text=Something's wrong?") } },
      { name: 'ask', run: async (p) => { await p.getByRole('button', { name: /26-0141/ }).click(); await p.getByRole('button', { name: "Something's wrong?" }).click(); await p.waitForSelector('text=Send to the office') } },
    ] },
  { name: 'customer-file', path: '/dev-harness/customer-file', ready: 'text=Ashley Gaines',
    states: [
      { name: 'notes-loaded', run: async (p) => { await p.waitForSelector('text=Materials ordered') } },
      { name: 'pricing-guard', run: async (p) => { await openPhoneNotes(p); await p.getByLabel('Message').fill('Signed at $18,400 today'); await p.waitForSelector("text=Looks like pricing") } },
      { name: 'mention-picker', run: async (p) => { await openPhoneNotes(p); await p.getByLabel('Message').fill('@Ril'); await p.waitForSelector('text=Riley Ops') } },
    ] },
  // The one list, the header's money line and the side at phone width, for each kind of file.
  { name: 'customer-file-new', path: '/dev-harness/customer-file-new', ready: 'text=Nothing on file yet.', states: [] },
  { name: 'customer-file-many', path: '/dev-harness/customer-file-many', ready: 'text=Christopher and Alexandra', states: [{ name: 'all-records', run: async (p) => { await p.getByText(/^Show \d+ more$/).click(); await p.getByTestId('record-row').last().scrollIntoViewIfNeeded() } }] },
  { name: 'customer-file-cancelled', path: '/dev-harness/customer-file-cancelled', ready: 'text=Ashley Gaines', states: [] },
  { name: 'customer-file-nomoney', path: '/dev-harness/customer-file-nomoney', ready: 'text=Ashley Gaines', states: [{ name: 'no-money', run: async (p) => { if ((await p.getByTestId('money-card').count()) !== 0) throw new Error('no money card without money access') } }] },
  { name: 'customer-file-service', path: '/dev-harness/customer-file-service', ready: 'text=Testing Tester', states: [] },
  { name: 'customer-file-with-lots', path: '/dev-harness/customer-file-with-lots', ready: 'text=Oak Ridge Homes', states: [] },
  { name: 'customer-file-lawn-job', path: '/dev-harness/customer-file-lawn-job', ready: 'text=Testing Tester', states: [] },
  { name: 'customer-file-lawn', path: '/dev-harness/customer-file-lawn', ready: 'text=Testing Tester',
    mock: async (p) => { await p.route('**/api/signing/templates', (route) => route.fulfill(json({ templates: [], saleFlow: true }))) },
    // Phone: More opens the bottom sheet, and Edit customer (a dialog the menu opens) still opens after the sheet closes.
    states: [{ name: 'more-sheet-then-edit', run: async (p) => {
      await p.getByRole('button', { name: 'More', exact: true }).first().click()
      await p.getByRole('button', { name: 'Edit customer' }).click()
      await p.waitForSelector('text=Name, phone, email and address.')
    } }] },
  { name: 'customer-file-send-form', path: '/dev-harness/customer-file-send-form', ready: 'text=Ashley Gaines',
    mock: async (p) => {
      await p.route('**/api/signing/templates', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ready: true, canManage: false, saleFlow: true, templates: [{ id: 't1', name: 'Photo release', page_count: 1, roles: [{ key: 'customer', label: 'Customer' }] }] }) }))
    },
    states: [{ name: 'more-then-saved-forms', run: async (p) => {
      // Send a form lives in the quick-action box now (the header's More menu holds Edit customer only).
      await p.getByTestId('quick-actions').getByRole('button', { name: 'Send a form' }).click()
      await p.waitForSelector('text=Photo release')
      await p.waitForSelector('text=Upload a new form')
    } }] },
  { name: 'signing-list', path: '/dev-harness/signing-list', ready: 'text=Photo release - Pat Lee >> visible=true',
    mock: async (p) => {
      await p.route('**/api/signing/templates', (route) => route.fulfill(json({ ready: true, canManage: false, templates: [] })))
      await p.route('**/api/signing/requests', (route) => route.fulfill(json(HARNESS_SIGNING_REQUESTS)))
    },
    states: [{ name: 'ticker-and-waiting-view', run: async (p) => {
      // Four tiles (2 across on a phone) that open a subset; "Showing" chip + Show all, and only waiting forms stay listed.
      const hrefs = await p.locator('section[aria-label="Forms at a glance"] a').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
      if (hrefs.length !== 4 || !hrefs.every((h) => h && h.startsWith('/signing?show='))) throw new Error(`forms tiles should open a subset: ${hrefs.join(' ')}`)
    } }] },
  { name: 'waiting-for-signature', path: '/dev-harness/waiting-for-signature', ready: 'text=Photo release >> visible=true',
    states: [{ name: 'today-queue', run: async (p) => {
      // Today's queue: each row opens that form's status; a count badge and a See all link; rows are at least 44px tall.
      const hrefs = await p.locator('[aria-label="Waiting for a signature"] a').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
      if (!hrefs.includes('/signing?open=r1') || !hrefs.includes('/signing?show=waiting')) throw new Error(`queue links wrong: ${hrefs.join(' ')}`)
      const h = await p.locator('[aria-label="Waiting for a signature"] a', { hasText: 'Pat Lee' }).evaluate((e) => e.getBoundingClientRect().height)
      if (h < 44) throw new Error(`queue row is ${h}px tall, under 44`)
    } }] },
  { name: 'signing-list-in-order', path: '/dev-harness/signing-list-in-order', ready: 'text=Lease - 12 Elm St >> visible=true',
    mock: async (p) => {
      await p.route('**/api/signing/templates', (route) => route.fulfill(json({ ready: true, canManage: false, templates: [] })))
      await p.route('**/api/signing/requests', (route) => route.fulfill(json(HARNESS_SIGNING_REQUESTS_IN_ORDER)))
      await p.route('**/api/signing/requests/sr*', (route) => route.fulfill(json(HARNESS_SIGNING_DETAIL_IN_ORDER)))
    },
    states: [{ name: 'waiting-on-2-of-3', run: async (p) => {
      // Sign in order (2026-12-21): the row and the detail name who it waits on and their place; only that signer gets Resend / Remind.
      await p.waitForSelector('text=Signed in order')
      if ((await p.locator('text=Waiting on: Tom Tenant (2 of 3)').count()) < 2) throw new Error('row and detail should both say Waiting on: Tom Tenant (2 of 3)')
      if ((await p.getByRole('button', { name: 'Remind' }).count()) !== 1) throw new Error('only the current signer can be reminded')
      await p.waitForSelector('text=Waits their turn')
    } }] },
  { name: 'send-document-in-order', path: '/dev-harness/send-document-in-order', ready: 'text=Sign in order',
    mock: async (p) => {
      await p.route('**/api/signing/templates', (route) => route.fulfill(json(HARNESS_SEND_TEMPLATES_IN_ORDER)))
      await p.route('**/api/signing/templates/t2', (route) => route.fulfill(json(HARNESS_SEND_TEMPLATE_IN_ORDER)))
    },
    states: [{ name: 'reorder-with-buttons', run: async (p) => {
      // The saved form opens with Sign in order on; the down button moves Owner to 2nd; the arrows are at least 44px.
      await p.getByRole('button', { name: 'Move Owner down' }).click()
      await p.waitForSelector('[aria-label="Signs 2 of 3"]')
      const h = await p.getByRole('button', { name: 'Move Tenant down' }).evaluate((e) => e.getBoundingClientRect().height)
      if (h < 44) throw new Error(`reorder button is ${h}px tall, under 44`)
    } }] },
  { name: 'signing-list-open', path: '/dev-harness/signing-list-open', ready: 'text=Access form - Bill Cox >> visible=true',
    mock: async (p) => {
      await p.route('**/api/signing/templates', (route) => route.fulfill(json({ ready: true, canManage: false, templates: [] })))
      await p.route('**/api/signing/requests', (route) => route.fulfill(json(HARNESS_SIGNING_REQUESTS)))
      await p.route('**/api/signing/requests/sr*', (route) => route.fulfill(json({ id: 'sr3', title: 'Access form - Bill Cox', status: 'declined', statusLabel: 'Declined', signers: [{ id: 's1', role: 'Customer', name: 'Bill Cox', email: 'bill@example.com', status: 'declined', signedAt: null }], events: [], hasSigned: false, hasCertificate: false, pdfSha256: null, voidReason: null, declineReason: 'Wrong address' })))
    },
    states: [{ name: 'opened-from-today', run: async (p) => {
      // Today's queue opens one request: it starts expanded and is on screen; tapping another row opens it too.
      await p.waitForSelector('text=Reason given: Wrong address')
      const row = p.locator('li', { hasText: 'Access form - Bill Cox' }).first()
      const { top, vh } = await row.evaluate((e) => ({ top: e.getBoundingClientRect().top, vh: window.innerHeight }))
      if (top < 0 || top > vh * 0.7) throw new Error(`opened row is not brought into view (top ${top} of ${vh})`)
      await p.getByRole('button', { name: /Photo release - Pat Lee/ }).click()
      await expect(p.getByRole('button', { name: /Photo release - Pat Lee/ })).toHaveAttribute('aria-expanded', 'true')
    } }] },
  { name: 'list-work-orders', path: '/dev-harness/work-orders', ready: 'text=WO-0015 >> visible=true',
    states: [{ name: 'ticker', run: async (p) => {
      // Four tiles that open a view; the Open / done dropdown no longer duplicates the view picker.
      await p.waitForSelector('text=Needs scheduling >> visible=true')
      const hrefs = await p.locator('section[aria-label="Work orders at a glance"] a').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
      if (hrefs.length !== 4 || !hrefs.every((h) => h && h.startsWith('/work-orders?view='))) throw new Error(`work order tiles should open views: ${hrefs.join(' ')}`)
      if (await p.getByLabel('Open / done').count()) throw new Error('Open / done duplicates the view picker')
    } }, { name: 'done-this-week-view', run: async (p) => { await expect(async () => { await pickView(p, 'Done this week'); await expect(p.getByText('WO-0012', { exact: true }).locator('visible=true').first()).toBeVisible({ timeout: 2_000 }) }).toPass({ timeout: 30_000 }); if (await p.getByText('WO-0015', { exact: true }).locator('visible=true').count()) throw new Error('an open order leaked into Done this week') } },
      { name: 'done-view', run: async (p) => { await expect(async () => { await pickView(p, 'Done'); await expect(p.getByText('WO-0012', { exact: true }).locator('visible=true').first()).toBeVisible({ timeout: 2_000 }) }).toPass({ timeout: 30_000 }) } }] },
  { name: 'list-customers', path: '/dev-harness/customers', ready: 'text=Ashley Gaines >> visible=true',
    states: [{ name: 'prospects', run: async (p) => { await pickView(p, 'Prospects (not sold yet)'); await p.waitForSelector('text=Dana Whitfield >> visible=true') } }] },
  { name: 'list-customers-empty-lawn', path: '/dev-harness/customers-empty-lawn', ready: 'text=Add your first customer' },
  { name: 'list-customers-recurring', path: '/dev-harness/customers-recurring', ready: 'text=Ashley Gaines >> visible=true',
    states: [{ name: 'recurring', run: async (p) => { await expect(async () => { await pickView(p, 'Recurring (active plan)'); await expect(p.getByText('Bill Cox').locator('visible=true')).toHaveCount(0, { timeout: 2_000 }) }).toPass({ timeout: 30_000 }); await p.waitForSelector('text=Ashley Gaines >> visible=true') } }, { name: 'one-time', run: async (p) => { await pickView(p, 'One-time (no plan)'); await p.waitForSelector('text=Bill Cox >> visible=true') } }] },
  { name: 'list-proposals', path: '/dev-harness/proposals', ready: 'text=P-00121 >> visible=true',
    states: [{ name: 'ticker-and-one-picker', run: async (p) => {
      // Four tiles that open a view, the dollar figure for someone who may see it, and NO second "Stage" dropdown beside the view picker.
      // A phone says it shorter so the third tile peeks in.
      await p.waitForSelector('[data-testid="filter-tiles"] >> text=Waiting >> visible=true')
      const hrefs = await p.locator('section[aria-label$="at a glance"] a').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
      if (hrefs.length !== 4 || !hrefs.every((h) => h && h.startsWith('/proposals?view='))) throw new Error(`proposals ticker should be 4 view links: ${hrefs.join(' ')}`)
      await p.waitForSelector('text=$18,400 >> visible=true')
      if (await p.getByLabel('Stage').count()) throw new Error('the Stage dropdown duplicates the view picker')
    } }, { name: 'accepted-this-week-view', run: async (p) => { await pickView(p, 'Accepted this week'); await p.waitForSelector('text=P-00118 >> visible=true'); if (await p.getByText('P-00121').locator('visible=true').count()) throw new Error('other rows leaked into the accepted-this-week view') } }] },
  { name: 'list-leads', path: '/dev-harness/leads', ready: 'text=Ashley Gaines >> visible=true' },
  { name: 'list-job-profit', path: '/dev-harness/job-profit', ready: 'text=Gaines >> visible=true',
    states: [{ name: 'low-margin', run: async (p) => { await pickView(p, 'Low margin (under 20%)'); await p.waitForSelector('text=Cox >> visible=true') } },
    { name: 'ticker-and-one-bar', run: async (p) => {
      // ONE summary with both profits, what is missing on one line, ONE bar (dates, views and the Filters button, no Apply).
      const summary = p.locator('section[aria-label="Job profit at a glance"]')
      for (const label of ['Contract', 'Expenses', 'Profit after commission', 'Profit before commission', 'Margin after commission']) await expect(summary.getByText(label, { exact: true })).toBeVisible()
      if (await p.getByRole('button', { name: 'Apply' }).count()) throw new Error('the old Apply button is back: filters apply live')
      await expect(p.getByRole('button', { name: /no commission recorded/ })).toBeVisible()
      await openFilters(p)
      for (const label of ['From', 'To', 'Job status', 'Source', 'Tracker status', 'Margin after commission', 'Payment', 'Cost lines', 'Commission']) {
        if (!(await p.getByLabel(label, { exact: true }).first().isVisible())) throw new Error(`filter ${label} is missing from the bar`)
      }
      // Cancelled jobs stay out until asked for by name; a filter applies live and the tiles follow the list.
      if (await p.getByText('Ortega').locator('visible=true').count()) throw new Error('a cancelled job shows in the default list')
      await p.getByLabel('Job status', { exact: true }).selectOption({ label: 'Cancelled' })
      await p.waitForSelector('text=Ortega >> visible=true')
      await p.getByLabel('Job status', { exact: true }).selectOption({ label: 'Job status: all (not cancelled)' })
      await openFilters(p)
      await p.getByLabel('Source', { exact: true }).selectOption({ label: 'Call Center' })
      await p.waitForSelector('text=Cox >> visible=true')
      if (await p.getByText('Gaines').locator('visible=true').count()) throw new Error('the Call Center source filter should leave only call center jobs')
    } }] },
  // 45 jobs, two losses, one without costs and a long builder and lot name: no sideways scrolling, and a row opens in place.
  { name: 'list-job-profit-long', path: '/dev-harness/job-profit?many=1', ready: 'text=Prestige Custom >> visible=true',
    states: [{ name: 'row-open', run: async (p) => {
      const row = p.locator('li > button, button[aria-label^="Details for"]').filter({ visible: true }).nth(1)
      await row.click()
      await expect(p.getByRole('link', { name: 'Open job', exact: true }).filter({ visible: true })).toBeVisible()
    } }] },
  { name: 'list-appointments', path: '/dev-harness/appointments', ready: 'text=Ashley Gaines >> visible=true',
    states: [{ name: 'ticker-and-one-picker', run: async (p) => {
      // Four filter tiles with the visit word, needs feedback first, and ONE control that says "Upcoming" (the saved-view picker; no second "When" dropdown).
      await p.waitForSelector('text=Needs feedback >> visible=true')
      const tiles = p.getByTestId('filter-tiles').locator('button')
      if (await tiles.count() !== 4) throw new Error(`appointments ticker should have 4 tiles, found ${await tiles.count()}`)
      if (!(await tiles.first().innerText()).includes('Needs feedback')) throw new Error('needs feedback is the first tile')
      const upcoming = await p.locator('select').evaluateAll((els) => els.filter((e) => (e as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() === 'Upcoming').length)
      if (upcoming !== 1) throw new Error(`expected ONE control showing Upcoming, found ${upcoming}`)
      // A tile filters this list, it does not leave the page.
      await tiles.first().click()
      await p.getByRole('link', { name: 'Log outcome' }).locator('visible=true').first().waitFor()
    } }, { name: 'this-week-view', run: async (p) => { await pickView(p, 'Inspections this week'); await p.waitForSelector('text=Bill Cox >> visible=true'); if (await p.getByText('Dana Whitfield').locator('visible=true').count()) throw new Error('last week leaked into the this-week view') } },{ name: 'needs-feedback', run: async (p) => { await pickView(p, 'Needs feedback'); await p.waitForSelector('text=Bill Cox >> visible=true') } }, { name: 'reassign', run: async (p) => { await p.getByRole('button', { name: /^More for / }).locator('visible=true').first().click(); await p.getByRole('button', { name: 'Reassign' }).click(); await p.waitForSelector('text=Reassign appointment') } }] },
  { name: 'list-opportunities', path: '/dev-harness/opportunities', ready: 'text=Bill Cox >> visible=true',
    // A deal opens in the side panel with Overview and Notes; the list stays.
    states: [{ name: 'deal-panel', run: async (p) => {
      await p.locator('a[data-row-link] >> visible=true').filter({ hasText: 'Bill Cox' }).first().click()
      const panel = p.getByTestId('side-panel')
      await panel.getByRole('link', { name: 'Open full page' }).waitFor()
      await panel.getByRole('tab', { name: 'Notes' }).click()
      await panel.getByLabel('Audience').waitFor()
    } }] },
  { name: 'list-leads-ticker', path: '/dev-harness/leads', ready: 'text=Ashley Gaines >> visible=true',
    states: [{ name: 'four-tiles', run: async (p) => {
      // Four ticker tiles with the change vs last week; each opens the list on its window / status; no "Estimate sent" tile.
      await p.waitForSelector('text=New leads this week >> visible=true')
      const hrefs = await p.locator('a[href^="/leads?"]').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
      for (const want of ['/leads?when=new_week', '/leads?status=new', '/leads?when=appt_week', '/leads?when=deal_week']) if (!hrefs.includes(want)) throw new Error(`missing tile link ${want}: ${hrefs.join(' ')}`)
      if (await p.getByText('Estimate sent').locator('visible=true').count()) throw new Error('the Estimate sent tile should be gone')
      if ((await p.getByTestId('ticker-change').count()) < 3) throw new Error('ticker tiles should show the change vs last week')
    } }, { name: 'window-chip', run: async (p) => {
      await p.goto('/dev-harness/leads?when=new_week'); await p.waitForSelector('text=Ashley Gaines >> visible=true')
      await p.getByText('New this week').first().waitFor()
    } }] },
  { name: 'list-opportunities-ticker', path: '/dev-harness/opportunities', ready: 'text=Bill Cox >> visible=true',
    states: [{ name: 'four-tiles', run: async (p) => {
      await p.waitForSelector('[data-testid="filter-tiles"] >> text=Waiting >> visible=true')
      const hrefs = await p.locator('a[href^="/opportunities?tile="]').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
      if (hrefs.length !== 4) throw new Error(`deals ticker should have 4 tile links, found ${hrefs.length}`)
    } }, { name: 'tile-list', run: async (p) => {
      await p.goto('/dev-harness/opportunities?tile=waiting'); await p.waitForSelector('text=Bill Cox >> visible=true')
      await p.getByTestId('tile-chip').waitFor()
      if (await p.getByText('Ashley Gaines').locator('visible=true').count()) throw new Error('rows outside the tile leaked into its list')
    } }] },
  { name: 'list-leads-stage-tabs', path: '/dev-harness/leads', ready: 'text=Riley Nguyen >> visible=true', mock: mockPipelineTabs,
    states: [{ name: 'tab-bar', run: async (p) => { await expect(p.getByRole('tab', { name: 'Opportunities' })).toBeVisible(); await expect(p.getByRole('tab', { name: 'Customers' })).toHaveCount(0) } }] },
  { name: 'list-opportunities-stage-tabs', path: '/dev-harness/opportunities', ready: 'text=Bill Cox >> visible=true', mock: mockPipelineTabs,
    states: [{ name: 'won-deal-not-listed', run: async (p) => { await expect(p.getByText('Ashley Gaines')).toHaveCount(0) } }] },
  ...(['ops', 'owner'] as const).map((who): Screen => ({
    name: `job-v2-${who}`, path: `/dev-harness/job-v2-${who}`, ready: '[data-testid=job-next]', mock: mockJob0037,
    states: [
      { name: 'materials', run: async (p) => { await openJobTab(p, 'materials'); await p.waitForSelector('#materials-section') } },
      { name: 'money', run: async (p) => { await openJobTab(p, 'money'); await p.waitForSelector('#payments-section') } },
      { name: 'files', run: async (p) => { await openJobTab(p, 'files'); await p.waitForSelector('#job-files-section') } },
      { name: 'trades-card-contained', run: async (p) => { await expectTradesCardContained(p, async () => { await openJobTab(p, 'crews') }) } },
      // History left the "..." menu for the Activity tab. Its items close the menu when they open a dialog; the menu also
      // stays under the dialog layer (z-50) for the ones that keep it open.
      ...(who === 'owner' ? [{ name: 'more-dialog', run: async (p: Page) => {
        const menu = p.getByTestId('job-phone-more')
        await expect(async () => {
          if (!(await menu.isVisible())) await p.getByTestId('job-phone-more-toggle').click()
          await expect(menu).toBeVisible({ timeout: 1000 })
        }).toPass({ timeout: 15_000 })
        expect(Number(await menu.evaluate((el) => getComputedStyle(el).zIndex))).toBeLessThan(50)
        await menu.getByRole('button', { name: 'Cancel Job' }).click()
        await p.waitForSelector('text=Cancel job 26-0037')
        await expect(menu).toHaveCount(0)
      } }] : []),
      { name: 'run-sheet-email', run: async (p) => { await openJobTab(p, 'crews'); await p.getByRole('button', { name: 'Email' }).click(); await p.waitForSelector('text=Send the run sheet to') } },
      { name: 'activity', run: async (p) => { await openJobTab(p, 'notes'); await p.waitForSelector('text=Status: Sold → Scheduled >> visible=true') } },
    ],
  })),
  { name: 'catch-up-board', path: '/dev-harness/catch-up-board', ready: "text=Crew starts 2026-11-08 and materials aren't marked ordered. >> visible=true",
    states: [
      { name: 'stuck-chip', run: async (p) => {
        await p.getByTestId('filter-tiles').getByRole('button', { name: /^Stuck/ }).click()
        await p.waitForSelector("text=Crew starts 2026-11-08 and materials aren't marked ordered. >> visible=true")
      } },
      { name: 'mine-chip', run: async (p) => {
        await p.getByRole('button', { name: /^Filters/ }).click()
        await p.getByRole('button', { name: 'Mine', exact: true }).click()
        await p.waitForTimeout(200)
        if (await p.locator("text=Crew starts 2026-11-08 and materials aren't marked ordered. >> visible=true").count()) throw new Error('Mine shows a job owned by someone else')
      } },
    ] },
  { name: 'catch-up-job', path: '/dev-harness/catch-up-job', ready: 'text=Where this stands',
    mock: async (p) => { await p.route('**/api/ops/jobs/*/owner', (route) => route.fulfill(json(HARNESS_OWNER_CANDIDATES))) },
    states: [
      { name: 'no-owner-banner', run: async (p) => {
        await p.waitForSelector('[data-testid=no-owner-banner] >> visible=true')
        await p.locator('[data-testid=no-owner-banner] select option', { hasText: 'Dana Example' }).waitFor({ state: 'attached' })
      } },
      { name: 'owner-picker-in-box', run: async (p) => { await p.locator('[data-testid=catch-up-box] [data-testid=catch-up-owner]').click(); await p.locator('[data-testid=catch-up-box] select option', { hasText: 'Dana Example' }).waitFor({ state: 'attached' }) } },
    ] },
  { name: 'catch-up-job-v2', path: '/dev-harness/catch-up-job-v2', ready: 'text=Where this stands', mock: mockJob0037 },
  { name: 'signing-settings', path: '/dev-harness/signing-settings', ready: 'text=Send forms to sign',
    mock: async (p) => {
      const settings = { provider: 'native', consentStep: true, declineEnabled: false, autoFile: true, customDocuments: false, bulkDailyCap: 200, reminders: { enabled: false, days: [2, 5] }, extendDays: 7, emails: { signedCopy: false, declineNotice: false } }
      await p.route('**/api/admin/signing', async (route) => {
        if (route.request().method() === 'PATCH') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ settings: route.request().postDataJSON().settings }) })
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ settings }) })
      })
    },
    states: [{ name: 'sub-settings', run: async (p) => {
      const save = p.getByRole('button', { name: 'Save changes' })
      if (await save.isEnabled()) throw new Error('Save should be disabled before any change')
      // sub-settings stay hidden while their parent is off
      for (const t of ['Daily limit for bulk sends', 'Send a reminder after', 'Tell me when a customer declines']) {
        if (await p.getByText(t).isVisible().catch(() => false)) throw new Error(`${t} visible while its switch is off`)
      }
      await p.getByLabel('Let customers say “I can’t sign this”').check()
      await p.getByText('Tell me when a customer declines').waitFor()
      await p.getByLabel('Send forms to sign').check()
      const cap = p.getByLabel('Daily limit for bulk sends (people per day)')
      await cap.fill('abc')
      if (await save.isEnabled()) throw new Error('Save should be disabled for a bad daily limit')
      await cap.fill('150')
      await p.getByLabel('Remind customers who haven’t signed').check()
      await p.getByRole('button', { name: 'Remove 2 days' }).waitFor()
      await p.getByRole('button', { name: 'Remove 5 days' }).click()
      await p.getByRole('button', { name: '+ Add reminder' }).click()
      await p.getByRole('button', { name: '7 days' }).click()
      if (!(await save.isEnabled())) throw new Error('Save should be enabled after changes')
      await save.click()
      await p.waitForSelector('text="Saved"')
      await p.getByLabel('Send forms to sign').uncheck()
      if (await p.getByText('Daily limit for bulk sends').isVisible().catch(() => false)) throw new Error('bulk limit still visible after turning its switch off')
    } }] },
  // Customer booking link page: pick a day → pick a time → confirm → "You're booked for …" (the phone width is the point).
  { name: 'checkup-booking-page', path: '/dev-harness/checkup-booking-page', ready: 'text=Pick a day',
    mock: async (p) => {
      const days = ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-18']
      await p.route('**/api/book/*', (route) => route.request().method() === 'POST'
        ? route.fulfill(json({ ok: true, booked: { date: '2027-01-05', start: '10:00', end: '10:30' } }))
        : route.fulfill(json({ days: days.map((date) => ({ date, slots: ['09:30', '10:00', '10:30', '13:00', '13:30', '16:30'].map((start) => ({ start, end: start })) })) })))
    },
    states: [
      { name: 'more-days', run: async (p) => { await p.getByRole('button', { name: 'More days' }).click(); await p.waitForSelector('text=Jan 18') } },
      { name: 'confirm-booked', run: async (p) => {
        await p.getByRole('button', { name: /Tue\s*Jan 5/ }).click()
        await p.waitForSelector('text=Pick a time on Tuesday, Jan 5')
        await p.getByRole('button', { name: '10:00 AM', exact: true }).click()
        await p.getByRole('button', { name: /Book Tuesday, Jan 5 at 10:00 AM/ }).click()
        await p.waitForSelector('text=You’re booked for Tuesday, Jan 5 at 10:00 AM')
      } },
    ] },
  { name: 'checkup-booking-unavailable', path: '/dev-harness/checkup-booking-page', ready: 'text=Online booking isn’t available right now',
    mock: async (p) => { await p.route('**/api/book/*', (route) => route.fulfill(json({ unavailable: true }))) } },
  { name: 'checkup-booking-booked', path: '/dev-harness/checkup-booking-booked', ready: 'text=Booked for Tuesday, Jan 5 at 10:00 AM' },
  { name: 'checkup-settings', path: '/dev-harness/checkup-settings', ready: 'text=When on, every finished job',
    states: [{ name: 'on-edit', run: async (p) => {
      const saveBody: unknown[] = []
      await p.route('**/api/admin/settings', async (route) => { saveBody.push(route.request().postDataJSON()); await route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true}' }) })
      const save = p.getByRole('button', { name: 'Save changes' })
      if (await save.isEnabled()) throw new Error('Save should be disabled before any change')
      await p.getByRole('switch', { name: 'Customer checkups' }).check()
      await p.waitForSelector('text=Inspections, after the job is finished')
      const example = p.getByTestId('checkup-example')
      await p.getByRole('button', { name: 'Remove 12 months' }).click()
      if (!/inspection in \w+ \d{4}, then a check-in every year after/.test((await example.textContent()) || '')) throw new Error('example did not update after removing a chip')
      await p.getByRole('button', { name: '+ Add inspection' }).click()
      await p.getByRole('button', { name: '9 months' }).click()
      if (!(await p.getByRole('button', { name: 'Remove 9 months' }).isVisible())) throw new Error('9 month chip missing')
      if (!(await save.isEnabled())) throw new Error('Save should be enabled after a change')
      await save.click()
      await p.waitForSelector('text="Saved"')
      const body = saveBody[0] as Record<string, unknown>
      if (JSON.stringify(body.inspectionMonths) !== '[6,9]' || body.enabled !== true) throw new Error(`unexpected save body ${JSON.stringify(body)}`)
      await p.getByRole('switch', { name: 'Customer checkups' }).uncheck()
      await p.waitForSelector('text=When on, every finished job')
    } }] },
  { name: 'catch-up-settings', path: '/dev-harness/catch-up-settings', ready: 'text=Flag a job as stuck' },
  { name: 'daily-welcome-settings', path: '/dev-harness/daily-welcome-settings', ready: 'text=Daily welcome' },
  { name: 'org-features-not-in-plan', path: '/dev-harness/org-features-plan', ready: 'text=Not in your plan — contact us to add it' },
  { name: 'support-plans', path: '/dev-harness/support-plans', ready: 'text=Which modules a company may use',
    mock: async (p) => {
      await p.route('**/api/support/profile**', (route) => route.fulfill(json({ plan: {
        from: { id: 'lawn_landscape', label: 'Lawn & landscape', unknownStoredId: null },
        to: { id: 'home_builder', label: 'Home builder', version: 1, description: 'Builds homes' },
        resetFeatures: false,
        features: [{ key: 'canvassing', label: 'Door knocking (Canvass app)', now: false, after: false, keptByOwnSwitch: false }],
        trades: { add: ['Framing'], turnOn: [], keep: ['Lawn care'] },
        words: [{ key: 'proposal', now: 'Quote', after: 'Proposal' }],
        other: ['Menu order: Today · Work · Customers · Pipeline · Money · Insights'],
        noChange: false,
      }, fingerprint: 'fp-test' })))
    },
    states: [
      { name: 'other-company', run: async (p) => { await p.getByLabel('Company').selectOption('o2'); await p.waitForSelector('text=No plan set yet') } },
      { name: 'business-type-preview', run: async (p) => { await p.getByLabel('Switch to').selectOption('home_builder'); await p.waitForSelector('text=What changes with Home builder') } },
    ] },
  { name: 'org-features', path: '/dev-harness/org-features', ready: 'text=Turn off what your company doesn’t use' },
  { name: 'org-profile', path: '/dev-harness/org-profile', ready: 'text=Contact support to change it' },
  { name: 'sales-tax', path: '/dev-harness/sales-tax', ready: 'text=Rates stack' },
  { name: 'pay-page', path: '/dev-harness/pay-page', ready: 'text=Amount due',
    states: [
      { name: 'part-and-save', run: async (p) => { await p.getByRole('button', { name: 'Pay a different amount' }).click(); await p.getByLabel('Amount to pay now').fill('40'); await p.getByLabel(/Save my card/).check(); await p.waitForSelector('text=I authorize') } },
    ] },
  { name: 'portal-signin', path: '/dev-harness/portal-signin', ready: 'text=Email me a link',
    states: [{ name: 'sent', run: async (p) => { await p.route('**/api/portal/request-link', (r) => r.fulfill(json({ ok: true }))); await p.getByLabel('Your email or phone number').fill('dana@example.com'); await p.getByRole('button', { name: 'Email me a link' }).click(); await p.waitForSelector('text=Check your email') } }] },
  { name: 'portal-link-problem', path: '/dev-harness/portal-link-problem', ready: 'text=expired or was already used', states: [] },
  { name: 'portal-open-problem', path: '/dev-harness/portal-open-problem', ready: 'text=did not open from here', states: [] },
  { name: 'portal-batch', path: '/dev-harness/portal-batch', ready: 'text=Invoice B-0003', states: [] },
  { name: 'money-header', path: '/dev-harness/money-header', ready: 'text=Billed, last 7 days', mock: async (p) => {
    await p.route('**/api/customers/search*', (route) => route.fulfill(json({ customers: [{ id: 'cust-1', name: 'Pat Lee', address_text: '14 Oak Lane' }] })))
    await p.route('**/api/customers/*/invoices/new', (route) => route.fulfill(json(HARNESS_NEW_INVOICE_OFFER)))
  },
    states: [{ name: 'pick-customer', run: async (p) => { await p.getByRole('button', { name: 'New invoice' }).click(); await p.getByLabel('Search customers').fill('Pat'); await p.waitForSelector('text=14 Oak Lane >> visible=true') } }] },
  { name: 'bill-finished-jobs', path: '/dev-harness/bill-finished-jobs', ready: 'text=Job 26-0101', mock: async (p) => {
    await p.route('**/api/invoice-batches/billable*', (route) => route.fulfill(json(HARNESS_BILLABLE)))
  },
    states: [{ name: 'one-development', run: async (p) => { await p.getByLabel('Development').selectOption('Pine Glen'); await p.waitForSelector('text=Job 26-0103') } }] },
  { name: 'batch-detail', path: '/dev-harness/batch-detail', ready: 'text=Master invoice B-0003', mock: async (p) => {
    await p.route('**/api/invoice-batches/*', (route) => route.fulfill(json({ batch: HARNESS_BATCH_DOC })))
  },
    states: [{ name: 'record-payment', run: async (p) => { await p.getByRole('button', { name: 'Record payment' }).click(); await p.waitForSelector('text=split over the houses') } }] },
  { name: 'portal-roofing', path: '/dev-harness/portal-roofing', ready: 'text=Materials ordered', states: [] },
  { name: 'portal-logo', path: '/dev-harness/portal-logo', ready: 'text=Materials ordered', states: [] },
  { name: 'portal-upcoming-installs', path: '/dev-harness/portal-upcoming-installs', ready: 'text=Week of', states: [] },
  { name: 'portal-home', path: '/dev-harness/portal-home', ready: 'text=Upcoming visits',
    states: [{ name: 'message', run: async (p) => { await p.route('**/api/portal/messages', (r) => r.fulfill(json({ ok: true }))); await p.getByLabel('Write to us').fill('Can you come Thursday instead?'); await p.getByRole('button', { name: 'Send message' }).click(); await p.waitForSelector('text=Can you come Thursday instead?') } }] },
  { name: 'pay-page-paid', path: '/dev-harness/pay-page-paid', ready: 'text=Paid — thank you!' },
  { name: 'save-card-page', path: '/dev-harness/save-card-page', ready: 'text=Agree and add card' },
  { name: 'save-card-door-page', path: '/dev-harness/save-card-door-page', ready: 'text=Charged when your soft wash is done' },
  { name: 'online-payments-settings', path: '/dev-harness/online-payments-settings', ready: 'text=Connected — taking payments', mock: async (p) => {
    await p.route('**/api/admin/online-payments', (route) => route.fulfill(json({ featureOn: true, configured: true, ready: true, testMode: true, settings: { allowPartial: false, bankPayments: true, autopay: true, retryDays: [3, 7] }, account: { status: 'active', chargesEnabled: true, payoutsEnabled: false, detailsSubmitted: true, livemode: false, accountId: 'acct_1' } })))
  } },
  { name: 'quickbooks-settings', path: '/dev-harness/quickbooks-settings', ready: 'text=Needs to be reconnected', mock: async (p) => {
    await p.route('**/api/admin/quickbooks', (route) => route.fulfill(json({ featureOn: true, configured: true, status: 'needs_reconnect', companyName: 'Sample Lawn Care LLC', environment: 'production', reason: 'QuickBooks stopped accepting this connection. Please reconnect.', expiresSoon: false })))
    } },
  { name: 'quickbooks-mapping', path: '/dev-harness/quickbooks-mapping', ready: 'text=What goes where in QuickBooks', mock: async (p) => {
    const pick = (id: string, name: string) => ({ id, name })
    await p.route('**/api/admin/quickbooks/mapping', (route) => route.fulfill(json({
      settings: { startDate: null, invoiceMode: 'per_job', income: { defaultItemId: null, byTrade: {} }, tax: { mode: 'none', taxCodeId: null, rateMap: {} }, depositToAccountId: null, receivablesAccountId: null, bills: { enabled: true, expenseAccountId: null, classId: null }, vendors1099: [], confirmedAt: null, confirmedBy: null },
      suggested: { income: { defaultItemId: '5', byTrade: {} }, depositToAccountId: '35' },
      lists: { country: 'US', items: [{ ...pick('5', 'Roofing Sales'), type: 'Service' }], incomeAccounts: [], depositAccounts: [{ ...pick('35', 'Undeposited Funds'), subType: null }], receivableAccounts: [pick('84', 'Accounts Receivable')], expenseAccounts: [pick('70', 'Subcontractors')], taxCodes: [], classes: [], customTxnNumbers: null, unreadable: [] },
      problems: [{ field: 'startDate', message: 'Pick the date QuickBooks sending starts.' }],
      crmRates: [], vendors: [{ id: 'v1', name: 'Acme Roofing Supply' }], tradeSlugs: [], preview: { invoices: 3, payments: 2, bills: 1 }, today: '2026-11-12',
    })))
  } },
  { name: 'quickbooks-backfill', path: '/dev-harness/quickbooks-backfill', ready: 'text=Match what is already in QuickBooks', mock: async (p) => {
    await p.route('**/api/admin/quickbooks/backfill', (route) => route.fulfill(json({
      items: [
        { key: 'customer:c1', kind: 'customer', crmTable: 'customers', crmId: 'c1', label: 'Dana Twin', state: 'ambiguous', reason: 'More than one QuickBooks customer fits. Pick the right one.', candidates: [{ qbId: '11', label: 'Dana', detail: 'dana@example.com' }, { qbId: '12', label: 'Dana T', detail: 'dana@example.com · 9 Elm St' }], chosen: null },
        { key: 'customer:c2', kind: 'customer', crmTable: 'customers', crmId: 'c2', label: 'Pat Homeowner', state: 'certain', reason: null, candidates: [{ qbId: '10', label: 'Pat H', detail: 'pat@example.com' }], chosen: null },
      ],
      counts: { alreadyLinked: 4, certain: 1, ambiguous: 1, none: 0 }, qb: { customers: 40, jobs: 12, invoices: 30 }, willSend: { invoices: 3, payments: 2, bills: 1 }, truncated: false,
    })))
  }, states: [{ name: 'looked', run: async (p) => { await p.getByRole('button', { name: 'Look at QuickBooks' }).click(); await p.waitForSelector('text=Need your say') } }] },
  { name: 'quickbooks-setup', path: '/dev-harness/quickbooks-setup', ready: 'text=4. Start sending', mock: async (p) => {
    await p.route('**/api/admin/quickbooks', (route) => route.fulfill(json({ featureOn: true, configured: true, status: 'connected', companyName: 'Sample Roofing LLC', environment: 'production', reason: null, expiresSoon: false })))
    await p.route('**/api/admin/quickbooks/mapping', (route) => route.fulfill(json({
      settings: { startDate: '2026-11-01', invoiceMode: 'per_job', income: { defaultItemId: '5', byTrade: {} }, tax: { mode: 'none', taxCodeId: null, rateMap: {} }, depositToAccountId: '35', receivablesAccountId: null, bills: { enabled: false, expenseAccountId: null, classId: null }, vendors1099: [], confirmedAt: null, confirmedBy: null },
      suggested: {}, lists: { country: 'US', items: [{ id: '5', name: 'Roofing Sales', type: 'Service' }], incomeAccounts: [], depositAccounts: [{ id: '35', name: 'Undeposited Funds', subType: null }], receivableAccounts: [], expenseAccounts: [], taxCodes: [], classes: [], customTxnNumbers: null, unreadable: [] },
      problems: [], crmRates: [], vendors: [], tradeSlugs: [], preview: null, today: '2026-11-12', backfillDone: false, connected: true,
    })))
  } },
  { name: 'quickbooks-activity', path: '/dev-harness/quickbooks-activity', ready: 'text=QuickBooks activity', mock: async (p) => {
    await p.route('**/api/admin/quickbooks/activity**', (route) => route.fulfill(json({
      counts: { sent: 1, waiting: 0, needs_you: 1, skipped: 0, working: 0 },
      items: [
        { id: 'a1', state: 'needs_you', title: 'Send invoice 26-0001 for Pat Homeowner', when: '2026-11-11T15:00:00Z', message: 'QuickBooks already has someone named Pat Homeowner who does not match. Rename one of them in QuickBooks, then press Retry.', code: '6240', attempts: 1, nextAttemptAt: null, qbType: null, qbId: null, qbUrl: null, canAct: true },
        { id: 'a2', state: 'sent', title: 'Send payment for Pat Homeowner', when: '2026-11-11T14:00:00Z', message: null, code: null, attempts: 1, nextAttemptAt: null, qbType: 'Payment', qbId: '9', qbUrl: 'https://app.qbo.intuit.com/app/recvpayment?txnId=9', canAct: false },
      ],
    })))
  } },
  { name: 'quote-page', path: '/dev-harness/quote-page', ready: 'text=Optional extras — check what you want',
    mock: async (p) => { await p.route('**/api/q/*/price', (route) => route.fulfill(json({ fingerprint: 'harness0', price: { totalCents: 203300, discountCents: 0, taxRows: [{ label: 'Tax (7%)', cents: 13300 }], autoLines: [] } }))) },
    states: [{ name: 'option-ticked', run: async (p) => { await p.getByText('Driveway pressure wash').click(); await p.waitForTimeout(200) } }] },
  { name: 'quote-page-recurring', path: '/dev-harness/quote-page-recurring', ready: 'text=Recurring service' },
  { name: 'quote-page-recurring-only', path: '/dev-harness/quote-page-recurring-only', ready: 'text=Nothing due today' },
  { name: 'quote-page-approved', path: '/dev-harness/quote-page-approved', ready: 'text=Approved — thank you!' },
  { name: 'quote-page-softwash', path: '/dev-harness/quote-page-softwash', ready: 'text=Date of transaction: Monday, December 21, 2026' },
  { name: 'quote-page-softwash-signed', path: '/dev-harness/quote-page-softwash-signed?here=signed', ready: 'text=Save a card for payment',
    mock: async (p) => { await p.route('**/api/canvass/door-card**', (r) => r.fulfill(json(r.request().method() === 'POST' ? { url: `https://crm.example.com/pay/${'a'.repeat(43)}-s${'0'.repeat(32)}` } : { state: 'ask', when: '$300 when your soft wash is done' }))) },
    states: [{ name: 'qr', run: async (p) => { await p.getByRole('button', { name: 'Show QR code' }).click(); await p.waitForSelector('text=scans this with') } }] },
  { name: 'quote-page-softwash-here', path: '/dev-harness/quote-page-softwash-here?here=1', ready: 'text=Signing on our representative’s phone' },
  { name: 'price-approval-rep', path: '/dev-harness/price-approval', ready: 'text=Needs an owner or admin OK before it goes out', mock: async (p) => {
    await p.route('**/api/proposals/harness-proposal/price-approval', (route) => route.fulfill(json({ lockOn: true, fingerprint: 'fp1', timeZone: 'America/Chicago', state: 'needed', requestedAt: null, approvedAt: null, mayApprove: false, settings: { repBandPercent: 5 }, assessment: { listTotalCents: 200000, quotedNetCents: 170000, belowPercent: 15, typedCount: 0, exceedsRepLimit: true, changes: [{ name: 'Bermuda sod, 10 pallets with a rather long line name for a phone', listCents: 20000, priceCents: 17000, reason: 'Matching a competitor quote the customer showed us', belowPercent: 15 }] }, log: [{ id: 'l1', kind: 'override', lineName: 'Bermuda sod', listCents: 20000, newCents: 17000, belowPercent: 15, reason: 'Matching a competitor', at: '2026-12-02T15:00:00.000Z', byName: 'Riley Rep' }] })))
  } },
  { name: 'price-approval-owner', path: '/dev-harness/price-approval', ready: 'text=Send back…', mock: async (p) => {
    await p.route('**/api/proposals/harness-proposal/price-approval', (route) => route.fulfill(json({ lockOn: true, fingerprint: 'fp1', timeZone: 'America/Chicago', state: 'needed', requestedAt: null, approvedAt: null, mayApprove: true, settings: { repBandPercent: 5 }, assessment: { listTotalCents: 200000, quotedNetCents: 170000, belowPercent: 15, typedCount: 0, exceedsRepLimit: true, changes: [{ name: 'Bermuda sod, 10 pallets with a rather long line name for a phone', listCents: 20000, priceCents: 17000, reason: 'Matching a competitor quote the customer showed us', belowPercent: 15 }] }, log: [{ id: 'l1', kind: 'override', lineName: 'Bermuda sod', listCents: 20000, newCents: 17000, belowPercent: 15, reason: 'Matching a competitor', at: '2026-12-02T15:00:00.000Z', byName: 'Riley Rep' }] })))
  } },
  { name: 'price-lock-settings', path: '/dev-harness/price-lock-settings', ready: 'text=Lock prices to the price book', mock: async (p) => {
    await p.route('**/api/admin/quote-pricing', (route) => route.fulfill(json({ settings: { lockPrices: true, repBandPercent: 5, repTypedLines: false }, ready: true })))
  } },
  { name: 'quote-margin-settings', path: '/dev-harness/quote-margin-settings', ready: 'text=Show the margin bar on quotes', mock: async (p) => {
    await p.route('**/api/admin/quote-margin', (route) => route.fulfill(json({ settings: { panel: true, quickPricing: true, targetPercent: 30, overheadCents: 0, sodWastePercent: 0, tripMinMiles: 70, tripItemId: '11111111-2222-4333-8444-555555555555' }, tripChoices: [{ id: '11111111-2222-4333-8444-555555555555', name: 'Travel fee', rateCents: 15000 }] })))
  } },
  { name: 'quick-pricing', path: '/dev-harness/quick-pricing', ready: 'text=Services on this quote' },
  { name: 'fast-start-sheet', path: '/dev-harness/fast-start-sheet', ready: 'text=Builder or customer', mock: async (p) => {
    await p.route('**/api/customers/search**', (route) => route.fulfill(json({ customers: [{ id: 'b1', name: 'D.R. Horton', address_text: null, category: 'new_build' }] })))
    await p.route('**/api/customers/b1/properties', (route) => route.fulfill(json({ ready: true, properties: [{ id: 'l1', customer_id: 'b1', community: 'Wesley Park', lot: '14', address_text: '14 Oak Ridge Ln', active: true }] })))
  } },
  { name: 'quote-send-card', path: '/dev-harness/quote-send-card', ready: 'text=Customer approval link', mock: async (p) => {
    await p.route('**/api/proposals/harness-proposal/quote-link', (route) => route.fulfill(json({ opportunityId: 'opp-harness', customerEmail: 'pat@example.test', status: 'draft', optionalCount: 2, totalCents: 180000, deposit: { mode: 'percent', percent: 25, fixedCents: 0, overridden: false, cents: 45000 }, company: { depositMode: 'percent', depositPercent: 25, depositFixedCents: 0 }, problems: [], link: null, approval: null })))
    await p.route('**/api/opportunities/opp-harness/sale-credit', (route) => route.fulfill(json({ closerUserId: 'u1', setterUserId: '', isSelfGenerated: false, locked: false, canChange: true })))
    await p.route('**/api/users', (route) => route.fulfill(json({ users: [{ id: 'u1', full_name: 'Sam Closer' }, { id: 'u2', full_name: 'Riley Setter' }] })))
  } },
  { name: 'proposal-email', path: '/dev-harness/proposal-email/harness-proposal', ready: 'text=Quote summary', mock: async (p) => {
    const proposal = { id: 'harness-proposal', proposal_number: 'P-01001', customer_name: 'Sam Sample', customer_email: 'sam.sample.with.a.rather.long.address@example.test', customer_phone: '(704) 555-0100', customer_address: '12 Example Street, Concord NC', title: 'Roof replacement', status: 'draft', subtotal: 14200, discount_amount: 0, discount_percent: 0, tax_rate: 0, tax_amount: 0, total: 14200, financing_available: false, created_at: '2026-12-30T15:00:00Z', sent_at: null, opportunity_id: 'opp-harness', project_id: null, cover_image_url: null, inspection_notes: [] }
    await p.route('**/api/proposals/harness-proposal', (route) => route.fulfill(json({ proposal, lineItems: [], company: { name: 'Example Exteriors', original: true }, measurement: null, content: null, rep: { full_name: 'Riley Rep' }, satelliteHidden: true, has_completed_installation_contract: false, agreement: null, role: 'admin', current_user_id: 'u1' })))
    await p.route('**/api/proposals/harness-proposal/email', (route) => route.fulfill(json({ ok: true, canEmail: true, to: proposal.customer_email, seen: 0, last: null, unconfirmed: { to: proposal.customer_email }, noDeal: false, expired: false, filename: 'P-01001_Sam_Sample.pdf', message: 'Hi Sam,\n\nYour proposal is attached. Reply to this email with any questions.\n\nThank you,\nRiley Rep', problem: null })))
  }, states: [{ name: 'sheet', run: async (p) => {
    await p.locator('button:visible', { hasText: 'Email proposal' }).first().click()
    await p.waitForSelector('[data-testid="email-attachment"]')
  } }] },
  { name: 'proposal-snapshot-history', path: '/dev-harness/proposal-snapshot-history', ready: 'text=History: versions shown to the customer', mock: async (p) => {
    await p.route('**/api/proposals/harness-proposal/snapshots**', (route) => route.fulfill(json({ snapshots: [
      { id: 's1', reason: 'pdf', createdAt: '2026-11-12T15:00:00.000Z', createdBy: 'u1', createdByName: 'Sam Closer with a rather long display name', total: 18432.5 },
      { id: 's2', reason: 'sent', createdAt: '2026-11-10T15:00:00.000Z', createdBy: 'u1', createdByName: 'Sam Closer', total: 17900 },
    ] })))
  } },
  { name: 'proposal-content-settings', path: '/dev-harness/proposal-content-settings', ready: 'text=Process steps', mock: async (p) => {
    const item = (t: string, b: string) => ({ title: t, body: b })
    const content = { coverSubtitle: 'Professional Roofing Services', processTitle: 'The Process', processSubtitle: 'Your roof replacement from start to finish', processSteps: [item('Initial Consultation', 'We assess your roof, discuss your needs, and provide a detailed proposal.'), item('Material Selection', 'Choose from premium roofing materials that fit your style and budget.')], whyUsTitle: 'Why Homeowners Choose {company}', whyUsItems: [item('Local & Long-Term', 'We are Charlotte-based and committed to serving our community for years to come.')], detailsSubtitle: 'Property information and roof measurements', proposalWord: 'Proposal' }
    await p.route('**/api/admin/proposal-content', (route) => route.fulfill(json({ content, defaults: content, companyName: 'Example' })))
  } },
  { name: 'quote-settings', path: '/dev-harness/quote-settings', ready: 'text=Deposit after approval', mock: async (p) => {
    await p.route('**/api/admin/quote-approval', (route) => route.fulfill(json({ settings: { depositMode: 'percent', depositPercent: 25, depositFixedCents: 0, linkDays: 30, terms: 'Work is scheduled within two weeks.' } })))
  } },
  { name: 'invoice-online', path: '/dev-harness/invoice-online', ready: 'text=Copy pay link' },
  { name: 'price-list', path: '/dev-harness/price-list', ready: 'text=for this customer use' },
  { name: 'tax-exemption', path: '/dev-harness/tax-exemption', ready: 'text=Tax exempt (no sales tax' },
  { name: 'admin-settings', path: '/dev-harness/admin-settings', ready: 'text=Customer-facing brand',
    states: [{ name: 'editing-brand', run: async (p) => { await p.getByLabel('Website').fill('example.test/roofing'); await p.waitForTimeout(200) } }] },
  { name: 'admin-settings-readonly', path: '/dev-harness/admin-settings-readonly', ready: 'text=Only an owner can change these' },
  // Doors waiting on a shared phone (2026-12-26): another login's, ones with no name, and the warning at sign-out.
  { name: 'unsent-doors', path: '/dev-harness/unsent-doors', ready: 'text=belong to another login',
    states: [
      { name: 'not-mine-hides-the-question', run: async (p) => { await p.getByRole('button', { name: 'Not mine' }).click(); await p.waitForSelector('text=Did you knock', { state: 'detached' }); await p.waitForSelector('text=belong to another login') } },
      { name: 'confirm-names-login-and-company', run: async (p) => {
        await p.getByRole('button', { name: 'Yes, send as Jordan' }).click()
        await p.waitForSelector('text=Send 2 unsent doors as Jordan Vale?')
        await p.waitForSelector('text=Company: Example Lawn & Landscape')
      } },
      { name: 'sign-out-warning', run: async (p) => {
        await p.evaluate(() => localStorage.setItem('canvass-offline-store', JSON.stringify({ state: { pendingLeads: [{ id: '1' }, { id: '2' }, { id: '3' }] }, version: 0 })))
        await p.getByRole('button', { name: 'Sign Out', exact: true }).click()
        await p.waitForSelector('text=3 unsent doors on this phone')
        await p.waitForSelector('text=Stay signed in')
      } },
    ] },
  // Changes to saved pins that waited with no signal (2026-12-28): refused, and someone else's newer value kept.
  { name: 'queued-edits', path: '/dev-harness/queued-edits', ready: 'text=12 waiting to send',
    states: [{ name: 'remove-asks-first', run: async (p) => { await p.getByRole('button', { name: 'Remove' }).click(); await p.waitForSelector('text=It was not saved, and it will be gone from this phone.') } }] },
  { name: 'unsent-doors-reload', path: '/dev-harness/unsent-doors-reload', ready: 'text=Someone else signed in on this phone' },
  { name: 'moved-host-pending', path: '/dev-harness/moved-host-pending', ready: 'text=Try again' },
  { name: 'moved-host-attention', path: '/dev-harness/moved-host-attention', ready: 'text=Continue anyway to crm.example.test' },
  { name: 'moved-host-ready', path: '/dev-harness/moved-host-ready', ready: 'text=Tap to continue at crm.example.test' },
  { name: 'pay-week', path: '/dev-harness/pay-week', ready: 'text=Needs you (4)',
    states: [
      { name: 'person-open', run: async (p) => { await p.getByRole('button', { name: /Jordan Vale/ }).click(); await p.waitForSelector('text=Change') } },
      { name: 'by-job', run: async (p) => { await p.getByRole('tab', { name: /By job/ }).click(); await p.waitForSelector('text=Job 26-0141') } },
      { name: 'fix-sheet', run: async (p) => { await p.getByRole('button', { name: 'Fix a mistake' }).click(); await p.waitForSelector('text=Take money back') } },
      { name: 'export-more-menu', run: async (p) => { await p.getByText('More', { exact: true }).click(); await p.waitForSelector('text=Download raw CSV') } },
      { name: 'tiles-and-pinned-approve', run: async (p) => { await p.waitForSelector('text=Total to pay'); await p.getByText('Waiting', { exact: true }).waitFor(); const b = await p.getByRole('button', { name: /^Approve/ }).boundingBox(); const vh = p.viewportSize()!.height; if (!b || b.y + b.height > vh) throw new Error('Approve is not pinned inside the phone screen') } },
      { name: 'approve-sheet', run: async (p) => { await p.getByRole('button', { name: /^Approve/ }).click(); await p.waitForSelector('text=Email each person their statement') } },
      { name: 'blocked-by-minimum', run: async (p) => { await p.route('**/api/admin/payroll/pay-week', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...PAY_WEEK, canApprove: false, blockedBy: { code: 'minimum_unanswered', text: 'Answer the weekly minimum for 1 person first.', count: 1 } }) })); await p.reload(); await p.waitForSelector('text=Answer the weekly minimum for 1 person first.') } },
      { name: 'change-sheet', run: async (p) => { await p.getByRole('tab', { name: /By job/ }).click(); await p.getByRole('button', { name: 'Change who gets what' }).first().click(); await p.waitForSelector('text=Total 18% of the base'); await p.getByRole('button', { name: '+ Add someone' }).click() } },
      { name: 'preview-pay-sheets-button', run: async (p) => { await p.getByRole('button', { name: 'Preview pay sheets' }).scrollIntoViewIfNeeded(); await p.waitForSelector('text=Preview pay sheets') } },
      { name: 'pay-sheets-in-page', run: async (p) => { await p.route('**/api/admin/payroll/pay-week/pay-sheet**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ companyName: 'Acme Exteriors', colors: { primary: '#222222', accent: '#555555', text: '#111111', light: '#F2F2F2' }, generatedOn: '2026-12-02', logoHref: null, entries: [{ userId: 'u-riley', filename: 'Riley_Moss_Pay_Sheet_2026-10-30.pdf', sheet: { person: 'Riley Moss', payDate: '2026-10-30', preview: true, showMath: false, carried: 0, total: 1400, rows: [{ customer: 'Ashley Gaines', address: '12 Elm St', payType: 'Sales Commission', amount: 1400, running: 1400 }] } }] }) })); await p.getByRole('button', { name: 'Preview pay sheets' }).click(); await p.waitForSelector('text=Preview made Dec 2, 2026'); await p.waitForSelector('text=Preview - not final'); await p.getByRole('link', { name: 'Download PDF' }).waitFor() } },
      { name: 'advances', run: async (p) => { await p.waitForSelector('text=still owed'); await p.getByRole('button', { name: 'Record an advance' }).click(); await p.waitForSelector('text=Take it back') } },
      { name: 'schedule-sheet', run: async (p) => { await p.getByRole('button', { name: 'Change', exact: true }).first().click(); await p.getByLabel('Week starts on').selectOption('1'); await p.waitForSelector('text=First week on it') } },
    ] },
  { name: 'siding-walls', path: '/dev-harness/siding-walls', ready: '[data-testid=wall-builder]', mock: sidingWallsMock,
    states: [
      { name: 'stories-fill-height-and-total-follows', run: async (p) => {
        await p.waitForSelector('[data-testid=wall-row]')
        const rows = p.getByTestId('wall-row')
        if ((await rows.count()) !== 3) throw new Error('expected one row per wall')
        const before = await p.getByTestId('wall-total-squares').innerText()
        await rows.nth(1).getByLabel('Stories').selectOption('2')
        const h = await rows.nth(1).getByLabel('Height ft', { exact: true }).inputValue()
        if (Number(h) !== 19) throw new Error(`2 stories should fill 19 ft, got ${h}`)
        const after = await p.getByTestId('wall-total-squares').innerText()
        if (before === after) throw new Error('the total did not move')
        const src = await p.getByTestId('wall-source').allInnerTexts()
        if (src.join(',') !== 'Lidar,Typed,Typed') throw new Error(`badges: ${src}`)
        await p.waitForSelector('[data-testid=order-reference]')
      } },
      { name: 'split-and-add-wall', run: async (p) => {
        await p.getByRole('button', { name: 'Split in two' }).first().click()
        if ((await p.getByTestId('wall-row').count()) !== 4) throw new Error('split should add a row')
        await p.getByRole('button', { name: '+ Add wall' }).click()
        if ((await p.getByTestId('wall-row').count()) !== 5) throw new Error('add should add a row')
      } },
    ] },
  { name: 'area-measure', path: '/dev-harness/area-measure', ready: '[data-testid=yard-map]', mock: yardScreenMock,
    states: [
      { name: 'draw-lawn', run: async (p) => {
        await p.getByRole('button', { name: '+ Lawn', exact: true }).click()
        await p.getByTestId('yard-map').click({ position: { x: 60, y: 60 } })
        await p.getByTestId('yard-map').click({ position: { x: 260, y: 60 } })
        await p.waitForSelector('text=2 points')
        await p.getByTestId('yard-map').click({ position: { x: 260, y: 220 } })
        await p.waitForSelector('[data-testid=yard-live]')
        const live = sqftOf(await p.getByTestId('yard-live').innerText())
        if (!(live > 1000)) throw new Error(`live area looks wrong: ${live}`)
        await p.getByRole('button', { name: 'Done', exact: true }).click()
        await p.waitForSelector('[data-testid=yard-totals] >> text=Lawn', { state: 'attached' })
        const totals = sqftOf(await p.getByTestId('yard-totals').textContent())
        if (Math.abs(totals - live) > 1) throw new Error(`total ${totals} should equal the shape ${live}`)
      } },
      { name: 'undo-last-point', run: async (p) => {
        await p.getByRole('button', { name: '+ Lawn', exact: true }).click()
        for (const [x, y] of [[50, 50], [200, 50], [200, 200]]) await p.getByTestId('yard-map').click({ position: { x, y } })
        await p.getByRole('button', { name: 'Undo point' }).click()
        await p.waitForSelector('text=2 points. Keep tapping.')
      } },
      { name: 'cutout-comes-out-of-lawn', run: async (p) => {
        await drawShape(p, '+ Lawn', 40, 40, 240)
        const lawn = sqftOf(await p.getByTestId('yard-totals').textContent())
        await drawShape(p, '+ Cut-out', 100, 100, 60)
        await p.waitForSelector('text=Lawn (after cut-outs)', { state: 'attached' })
        const net = sqftOf(await p.getByTestId('yard-totals').textContent())
        if (!(net < lawn)) throw new Error(`cut-out did not reduce the lawn: ${lawn} -> ${net}`)
      } },
      { name: 'cutout-leaves-a-hole', run: async (p) => {
        await drawShape(p, '+ Lawn', 40, 40, 240)
        await drawShape(p, '+ Cut-out', 100, 100, 60)
        // a lawn fill with a hole: one region, two rings (outer + the house)
        await p.waitForFunction(() => ((window as any).__yardPolys || []).some((x: any) => Array.isArray(x.o.paths) && Array.isArray(x.o.paths[0]) && x.o.paths.length === 2))
      } },
      { name: 'cutout-half-off-lawn-removes-half', run: async (p) => {
        await drawShape(p, '+ Lawn', 80, 40, 200)
        const lawn = sqftOf(await p.getByTestId('yard-totals').textContent())
        // 80 x 80 px cut-out whose left half hangs off the lawn: 40 x 80 px sits on it (1 px^2 = 0.1153 sq ft at this latitude)
        await p.getByRole('button', { name: '+ Cut-out', exact: true }).click()
        for (const [x, y] of [[40, 100], [120, 100], [120, 180], [40, 180]]) await p.getByTestId('yard-map').click({ position: { x, y } })
        await p.getByRole('button', { name: 'Done', exact: true }).click()
        await p.waitForSelector('text=Lawn (after cut-outs)', { state: 'attached' })
        const net = sqftOf(await p.getByTestId('yard-totals').textContent())
        const removed = lawn - net
        const want = 40 * 80 * 0.1153
        if (Math.abs(removed - want) > 12) throw new Error(`removed ${removed} sq ft, wanted about ${want} (only the half on the lawn)`)
      } },
      { name: 'toolbar-five-chips-no-wrap', run: async (p) => {
        const chips = p.getByRole('group', { name: 'What are you measuring' }).getByRole('button')
        if ((await chips.count()) !== 5) throw new Error('expected five shape chips')
        for (let i = 0; i < 5; i++) {
          const b = (await chips.nth(i).boundingBox())!
          if (b.height > 48 || b.height < 44) throw new Error(`chip ${i} is ${b.height}px tall (wrapped or too small)`)
        }
        if (await p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) throw new Error('sideways page scroll')
      } },
      { name: 'house-outline-walls-and-eaves', run: async (p) => {
        const sent = await captureYardSave(p)
        // A house needs no lawn first. The live line shows walls and eaves, est.
        await p.getByRole('button', { name: '+ House', exact: true }).click()
        await tapSquare(p, 80, 80, 100)
        await p.waitForSelector('[data-testid=yard-live] >> text=Walls ≈')
        const two = (await p.getByTestId('yard-live').innerText()).match(/Walls ≈ ([\d,]+) sq ft \(est\.\) · Eaves ≈ ([\d,]+) ft \(est\.\) · 2 stories/)
        if (!two) throw new Error('live line should say walls, eaves and 2 stories, all est.')
        // The stories picker: 44 px taps; three stories = half again as much wall, the same eaves.
        const three = p.getByRole('button', { name: '3', exact: true })
        const box = await three.boundingBox()
        if (!box || box.height < 44) throw new Error('stories buttons must be at least 44 px tall')
        await three.click()
        await p.waitForSelector('[data-testid=yard-live] >> text=3 stories')
        const t = (await p.getByTestId('yard-live').innerText()).match(/Walls ≈ ([\d,]+) sq ft \(est\.\) · Eaves ≈ ([\d,]+) ft/)
        const w2 = Number(two[1].replace(/,/g, ''))
        const w3 = Number((t ?? [])[1]?.replace(/,/g, ''))
        if (Math.abs(w3 - w2 * 1.5) > 3 || t?.[2] !== two[2]) throw new Error(`3 stories should be 1.5x the walls with the same eaves: ${w2} -> ${w3}`)
        if (await p.getByTestId('yard-house-on-lawn').count()) throw new Error('no lawn drawn: no on-the-lawn note')
        await p.getByRole('button', { name: 'Done', exact: true }).click()
        await openDetails(p)
        await p.waitForSelector('[data-testid=yard-house-totals] >> text=House (est.)')
        await p.getByRole('button', { name: 'Save measurement' }).click()
        await p.waitForSelector('[data-testid=yard-save-msg]')
        const body = sent[0] as { shapes: Array<{ type: string; stories?: number; perimeterFeet?: number }> }
        if (body.shapes[0].type !== 'house' || body.shapes[0].stories !== 3 || !(Number(body.shapes[0].perimeterFeet) > 0)) throw new Error('save must send the house with its stories and perimeter')
      } },
      { name: 'cutout-needs-a-lawn-first', run: async (p) => {
        await p.getByRole('button', { name: '+ Cut-out', exact: true }).click()
        await p.waitForSelector('[data-testid=yard-status] >> text=Draw the lawn or a bed first, then cut out the house')
        // no cut-out was started: the buttons still say "+ ..." and there is no Done / Undo row
        if (await p.getByRole('button', { name: 'Done', exact: true }).count()) throw new Error('a cut-out was started with no lawn')
        await p.getByTestId('yard-map').click({ position: { x: 60, y: 60 } })
        if ((await p.evaluate(() => (window as any).__yardMarkers || []).then((m: unknown[]) => m.length)) !== 0) throw new Error('points were placed with no lawn')
        // with a lawn drawn it works
        await drawShape(p, '+ Lawn', 40, 40, 200)
        await p.getByRole('button', { name: '+ Cut-out', exact: true }).click()
        await p.waitForSelector('text=Tap the map to place the first point of the cut-out.')
      } },
      { name: 'cutout-with-only-beds-comes-out-of-beds', run: async (p) => {
        await drawShape(p, '+ Bed', 40, 40, 240)
        await p.getByRole('button', { name: '+ Cut-out', exact: true }).click()
        await p.waitForSelector('text=Tap the map to place the first point of the cut-out.')
        for (const [x, y] of [[100, 100], [160, 100], [160, 160]]) await p.getByTestId('yard-map').click({ position: { x, y } })
        await p.waitForSelector('[data-testid=yard-live] >> text=Comes out of beds:')
        if (!(await p.getByRole('button', { name: 'The beds' }).getAttribute('aria-pressed') === 'true')) throw new Error('should default to the beds')
      } },
      { name: 'max-zoom-answer-applies', run: async (p) => {
        await p.waitForFunction(() => ((window as any).__yardMaxReplies || []).length > 0)
        await p.evaluate(() => (window as any).__yardMaxReplies[0]({ status: 'OK', zoom: 18 }))
        if ((await p.evaluate(() => (window as any).__yardZoom)) !== 18) throw new Error('max zoom was not applied')
      } },
      { name: 'late-max-zoom-answer-ignored-after-zoom', run: async (p) => {
        await p.waitForFunction(() => ((window as any).__yardMaxReplies || []).length > 0)
        await p.evaluate(() => (window as any).__yardMapObj.setZoom(17))
        await p.evaluate(() => (window as any).__yardMaxReplies[0]({ status: 'OK', zoom: 18 }))
        if ((await p.evaluate(() => (window as any).__yardZoom)) !== 17) throw new Error('a late max-zoom answer overrode the person zooming')
      } },
      { name: 'drag-previews-once-per-frame', run: async (p) => {
        await drawShape(p, '+ Lawn', 40, 40, 200)
        const before = sqftOf(await p.getByTestId('yard-totals').textContent())
        await p.evaluate(() => {
          const g = (window as any).google.maps
          const m = (window as any).__yardMarkers[1]
          const c = m.o.position
          for (const k of [1, 2, 3]) m.emit('drag', { latLng: new g.LatLng(c.lat, c.lng + 0.0001 * k) })
        })
        await p.waitForFunction((b) => { const t = document.querySelector('[data-testid=yard-totals]')?.textContent ?? ''; const n = Number((t.match(/([\d,]+) sq ft/) ?? [])[1]?.replace(/,/g, '')); return n > b + 100 }, before)
      } },
      { name: 'back-asks-before-leaving-an-unsaved-drawing', run: async (p) => {
        await drawShape(p, '+ Lawn', 40, 40, 200)
        await p.getByRole('link', { name: 'Back', exact: true }).first().click()
        await p.waitForSelector('text=Leave without saving this measurement?')
        await p.getByRole('button', { name: 'Keep measuring' }).click()
        if (!p.url().includes('/dev-harness/area-measure')) throw new Error('left the screen after Keep measuring')
        await p.getByRole('link', { name: 'Back', exact: true }).first().click()
        await p.getByRole('button', { name: 'Leave', exact: true }).click()
        await p.waitForURL('**/dev-harness/yard-card', { timeout: 10_000 }).catch(() => { throw new Error('did not leave after Leave') })
      } },
      { name: 'cutout-previews-the-hole-live', run: async (p) => {
        await drawShape(p, '+ Lawn', 40, 40, 240)
        await p.getByRole('button', { name: '+ Cut-out', exact: true }).click()
        for (const [x, y] of [[100, 100], [160, 100], [160, 160]]) await p.getByTestId('yard-map').click({ position: { x, y } })
        await p.waitForSelector('[data-testid=yard-live] >> text=Comes out of lawn:')
        const live = sqftOf(await p.getByTestId('yard-live').textContent())
        const want = 1800 * 0.1153
        if (Math.abs(live - want) > 15) throw new Error(`comes out ${live}, wanted about ${want}`)
        // the lawn fill already has the hole while the cut-out is still being drawn
        await p.waitForFunction(() => ((window as any).__yardPolys || []).some((x: any) => Array.isArray(x.o.paths) && Array.isArray(x.o.paths[0]) && x.o.paths.length === 2))
        // a lawn alone is not labelled that way
      } },
      { name: 'crossing-keeps-points-and-dragging-fixes', run: async (p) => {
        await drawShape(p, '+ Lawn', 40, 40, 140)
        const pos = await p.evaluate(() => (window as any).__yardMarkers.map((m: any) => m.o.position))
        const drag = (i: number, to: { lat: number; lng: number }) => p.evaluate(([idx, t]) => {
          const g = (window as any).google.maps
          ;(window as any).__yardMarkers[idx as number].emit('dragend', { latLng: new g.LatLng((t as any).lat, (t as any).lng) })
        }, [i, to] as const)
        await drag(1, pos[2])
        await drag(2, pos[1])
        await p.waitForSelector('[data-testid=yard-status] >> text=Lawn 1: Lines cross — drag a point to fix it')
        await p.waitForSelector('[data-testid=yard-save-blocked] >> text=Your points are kept')
        if (!(await p.getByRole('button', { name: 'Save measurement' }).isDisabled())) throw new Error('Save must be off while a shape crosses')
        if ((await p.evaluate(() => (window as any).__yardMarkers.length)) !== 4) throw new Error('points were lost')
        await drag(1, pos[1])
        await drag(2, pos[2])
        await p.waitForFunction(() => !document.querySelector('[data-testid=yard-status]')?.textContent?.includes('Lines cross'))
        if (await p.getByRole('button', { name: 'Save measurement' }).isDisabled()) throw new Error('Save should come back once the lines no longer cross')
      } },
      { name: 'bed-materials-and-save', run: async (p) => {
        const sent = await captureYardSave(p)
        await drawShape(p, '+ Lawn', 40, 40, 240)
        await drawShape(p, '+ Bed', 60, 60, 108)
        await p.waitForSelector('[data-testid=yard-materials] >> text=est.', { state: 'attached' })
        const mat = await p.getByTestId('yard-materials').textContent() ?? ''
        if (!/Mulch: est\. [\d.]+ cu yd at 3 in/.test(mat) || !/Pine straw: est\. \d+ bales? at 50 sq ft per bale/.test(mat)) throw new Error(`materials text: ${mat}`)
        await p.getByRole('button', { name: 'Save measurement' }).click()
        await p.waitForSelector('[data-testid=yard-save-msg] >> text=Saved')
        const body = sent[0] as { customerId: string; lat: number; lng: number; shapes: Array<{ type: string }> }
        if (body.lat !== 30.176 || body.lng !== -84.375) throw new Error(`saved ${body.lat},${body.lng}: the property point, not the map centre, should be saved`)
        if (body.customerId !== 'cust-1' || body.shapes.length !== 2) throw new Error(`bad save body ${JSON.stringify(body).slice(0, 200)}`)
      } },
      { name: 'drag-a-point', run: async (p) => {
        await drawShape(p, '+ Lawn', 40, 40, 200)
        await p.waitForSelector('text=Drag the round points')
        const before = sqftOf(await p.getByTestId('yard-totals').textContent())
        await p.evaluate(() => {
          const g = (window as any).google.maps
          const m = (window as any).__yardMarkers[1]
          const c = m.o.position
          m.emit('dragend', { latLng: new g.LatLng(c.lat, c.lng + 0.0002) })
        })
        await p.waitForFunction((b) => { const t = document.querySelector('[data-testid=yard-totals]')?.textContent ?? ''; const n = Number((t.match(/([\d,]+) sq ft/) ?? [])[1]?.replace(/,/g, '')); return n > b + 100 }, before)
      } },
      { name: 'owner-changes-numbers', run: async (p) => {
        await p.route('**/api/area-measure/settings', (route) => route.fulfill(json({ settings: { mulchDepthIn: 4, strawSqftPerBale: 40, storyHeightFt: 9.5, wallCalibration: 1 }, canEdit: true })))
        await drawShape(p, '+ Bed', 60, 60, 108)
        await openDetails(p)
        await p.getByRole('button', { name: 'Change the estimate numbers (mulch, pine straw, house walls)' }).click()
        await p.getByLabel('Mulch depth (inches)').fill('4')
        await p.getByLabel('Pine straw: sq ft per bale').fill('40')
        await p.getByRole('button', { name: 'Save for the company' }).click()
        await p.waitForSelector('text=Saved for the whole company.')
        await p.waitForSelector('[data-testid=yard-materials] >> text=at 4 in deep', { state: 'attached' })
        // the help text shows the company's saved number, not just the starting one
        await p.waitForSelector('text=Your company uses 4 now (starting number 3)')
        await p.waitForSelector('text=Your company uses 40 now (starting number 50)')
      } },
      { name: 'lines-cross-redraw', run: async (p) => {
        await p.getByRole('button', { name: '+ Lawn', exact: true }).click()
        for (const [x, y] of [[60, 60], [240, 220], [240, 60], [60, 220]]) await p.getByTestId('yard-map').click({ position: { x, y } })
        await p.waitForSelector('[data-testid=yard-status] >> text=Lines cross — undo the last point or drag a point to fix it')
        if (!(await p.getByRole('button', { name: 'Done', exact: true }).isDisabled())) throw new Error('Done must be off while lines cross')
        // the points are all still there (4 round handles), and the crossing is drawn in red on the map
        if ((await p.evaluate(() => (window as any).__yardMarkers.length)) !== 4) throw new Error('points were lost while lines cross')
        await p.getByRole('button', { name: 'Undo point' }).click()
        await p.waitForSelector('text=3 points. Tap more, or press Done.')
        if (await p.getByRole('button', { name: 'Done', exact: true }).isDisabled()) throw new Error('Done should come back once the lines no longer cross')
      } },
      { name: 'long-save-message-stays-visible', run: async (p) => {
        await p.route('**/api/area-measure', (route) => route.request().method() === 'POST'
          ? route.fulfill(json({ error: 'Shape 1: the area does not match the outline, measure it again. If it keeps happening, close this screen, open it again from the customer file, and draw the shape once more before saving.' }, 400))
          : route.fulfill(json({ rows: [] })))
        await drawShape(p, '+ Lawn', 40, 40, 200)
        await p.getByRole('button', { name: 'Save measurement' }).click()
        await p.waitForSelector('[data-testid=yard-save-msg]')
        // The whole message and the Save button stay on screen (the bar grows upward; nothing hides behind it or off the bottom).
        await p.waitForFunction(() => {
          const vh = window.innerHeight
          const msg = document.querySelector('[data-testid=yard-save-msg]')!.getBoundingClientRect()
          const btn = Array.from(document.querySelectorAll('button')).find((b) => /Save measurement|Saved/.test(b.textContent || ''))!.getBoundingClientRect()
          return msg.top >= 0 && msg.bottom <= btn.top + 1 && btn.bottom <= vh + 1
        }, undefined, { timeout: 5000 }).catch(() => { throw new Error('the save message or the Save button is cut off') })
      } },
    ] },
  
  { name: 'dormer-controls', path: '/dev-harness/dormer-controls', ready: '[data-testid=dormer-banner]', states: [] },
  { name: 'gutter-measure', path: '/dev-harness/gutter-measure', ready: '[data-testid=yard-map]', mock: gutterScreenMock,
    states: [
      { name: 'draw-type-save-quote', run: async (p) => {
        // Opens ready to draw: a tap is a point, and after Done the next tap starts the next run.
        const box = (await p.getByTestId('yard-map').boundingBox())!
        const tap = (dx: number, dy = box.height / 2) => p.getByTestId('yard-map').click({ position: { x: dx, y: dy } })
        for (const dx of [40, 140]) await tap(dx)
        // While drawing, the map keeps at least 70% of the screen.
        const share = (await p.getByTestId('yard-map').boundingBox())!.height / p.viewportSize()!.height
        if (share < 0.7) throw new Error(`map share while drawing: ${share}`)
        if (await p.getByTestId('gutter-save-bar').isVisible()) throw new Error('the save bar shows while drawing')
        await p.getByRole('button', { name: 'Undo', exact: true }).click()
        await tap(180)
        await p.getByRole('button', { name: 'Done', exact: true }).click()
        for (const dx of [60, 160]) await tap(dx, box.height / 4)
        await p.getByRole('button', { name: 'Done', exact: true }).click()
        await p.getByRole('button', { name: 'Type a length', exact: true }).click()
        await p.getByLabel('Length in feet').fill('24')
        await p.getByLabel('Where is it? (optional)').fill('back porch')
        await p.getByRole('button', { name: 'Add', exact: true }).click()
        const total = await p.getByTestId('gutter-total').innerText()
        if (!/^\d+ ft, 0 corners, \d+ downspouts$/.test(total)) throw new Error(`total: ${total}`)
        await p.getByRole('button', { name: 'Put on quote', exact: true }).click()
        await p.getByTestId('gutter-choice').waitFor()
        await p.getByRole('button', { name: 'Gutters only New quote' }).waitFor()
        await p.getByRole('button', { name: 'With the roof New quote' }).waitFor()
      } },
    ] },
  { name: 'gutter-measure-saved', path: '/dev-harness/gutter-measure-saved', ready: '[data-testid=gutter-total]', mock: gutterScreenMock,
    states: [
      { name: 'runs-sheet', run: async (p) => {
        await p.getByRole('button', { name: /^Runs \(/ }).click()
        await p.getByRole('button', { name: 'Delete run 2' }).click()
        await p.getByRole('button', { name: 'Undo', exact: true }).click()
        await p.getByRole('button', { name: 'Company settings' }).click()
        await p.getByTestId('gutter-settings').locator('select').waitFor()
      } },
    ] },
  { name: 'crew-day-gutters', path: '/dev-harness/crew-day-gutters', ready: 'text=Green Team', mock: mockYardMaps },
  { name: 'crew-gutters', path: '/dev-harness/crew-gutters', ready: '[data-testid=crew-gutter-warning]', mock: mockYardMaps },
  { name: 'area-measure-readonly', path: '/dev-harness/area-measure-readonly', ready: 'text=Open this from a customer or lead to save it.', mock: yardScreenMock },
  { name: 'yard-card', path: '/dev-harness/yard-card', ready: '[data-testid=yard-card]',
    states: [
      { name: 'older-open', run: async (p) => { await p.getByText('Older measurements (1)').click(); await p.waitForSelector('text=lawn 11,800 sq ft') } },
      { name: 'house-line', run: async (p) => { await p.waitForSelector('[data-testid=yard-house-line] >> text=Walls ≈ 2,660 sq ft (est.) · Eaves ≈ 140 ft (est.) · 2 stories') } },
    ] },
]

// Measure yard is roomy: wide screens get a big map + side panel (Full screen / Esc, crosshair while a tool is on); phones and tablets
// get the map on the whole screen with a bottom tool bar, a Totals sheet and Save in thumb reach.
test.describe('area-measure / roomy map', () => {
  test('phone: map fills the screen, tools + Save at the bottom, totals sheet, no page scroll', async ({ page }, info) => {
    
    await mockApi(page)
    await mockYardMaps(page)
    await page.goto('/dev-harness/area-measure')
    await page.waitForSelector('[data-testid=yard-map]')
    const vh = page.viewportSize()!.height
    const vw = page.viewportSize()!.width
    const map = (await page.getByTestId('yard-map').boundingBox())!
    expect(map.height, `map is ${map.height}px of ${vh}`).toBeGreaterThan(vh * 0.5)
    expect(map.width).toBeGreaterThanOrEqual(vw - 1)
    const save = (await page.getByRole('button', { name: /Save measurement|Saved/ }).boundingBox())!
    expect(save.y + save.height).toBeLessThanOrEqual(vh + 1)
    expect(save.y).toBeGreaterThan(vh * 0.6)
    expect(await page.getByTestId('yard-map').evaluate((el) => getComputedStyle(el).touchAction)).toBe('none')
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')
    // chips sit in one row under the map
    const chips = await page.getByRole('group', { name: 'What are you measuring' }).boundingBox()
    expect(chips!.height).toBeLessThan(60)
    // the details sheet opens above the bar, inside the screen, and holds the totals
    await expect(page.getByTestId('yard-totals')).toBeHidden()
    for (let i = 0; i < 5; i++) await drawShape(page, '+ Lawn', 30 + i * 20, 30 + i * 25, 50)
    await openDetails(page)
    const back = (await page.getByRole('link', { name: 'Back', exact: true }).boundingBox())!
    const sheet = (await page.getByTestId('yard-details').boundingBox())!
    expect(sheet.y, 'the sheet must not cover the header / Back').toBeGreaterThanOrEqual(back.y + back.height - 1)
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(save.y + 1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    // draw with the sheet closed: the map is reachable and the point count follows
    await page.getByRole('button', { name: /^Totals/ }).click()
    await page.getByRole('button', { name: '+ Lawn', exact: true }).click()
    await page.getByTestId('yard-map').click({ position: { x: 60, y: 60 } })
    await page.waitForSelector('text=1 point. Keep tapping.')
  })

  test.describe('wide screen', () => {
    test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false })

    test('big map beside a side panel; Full screen, Esc; crosshair while a tool is on', async ({ page }, info) => {
      test.skip(info.project.name !== 'iphone-13')
      await mockApi(page)
      await mockYardMaps(page)
      await page.goto('/dev-harness/area-measure')
      await page.waitForSelector('[data-testid=yard-map]')
      const map = (await page.getByTestId('yard-map').boundingBox())!
      const panel = (await page.getByRole('complementary', { name: 'Measuring tools' }).boundingBox())!
      expect(map.width, 'map uses the width the panel leaves').toBeGreaterThan(1440 * 0.7)
      expect(map.height, `map height ${map.height}`).toBeGreaterThan(900 * 0.75)
      expect(panel.x).toBeGreaterThanOrEqual(map.x + map.width - 1)
      expect(panel.width).toBeLessThan(420)
      // totals are in the panel, no sheet button on a wide screen
      await expect(page.getByTestId('yard-totals')).toBeVisible()
      await expect(page.getByRole('button', { name: /^Totals/ })).toBeHidden()
      // the property is shown close up
      expect(await page.evaluate(() => (window as any).__yardZoom)).toBe(20)
      // crosshair only while a tool is on
      expect(await page.evaluate(() => (window as any).__yardCursor ?? null)).toBeNull()
      await page.getByRole('button', { name: '+ Lawn', exact: true }).click()
      await page.waitForFunction(() => (window as any).__yardCursor === 'crosshair')
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.waitForFunction(() => (window as any).__yardCursor === null)
      // a banner above the tool (like "What's new") pushes the workspace down: its height follows, nothing runs off the screen
      await page.evaluate(() => { const d = document.createElement('div'); d.style.height = '60px'; d.id = 'fake-banner'; document.body.insertBefore(d, document.body.firstChild) })
      await page.waitForFunction(() => { const r = document.querySelector('[data-testid=yard-workspace]')!.getBoundingClientRect(); return r.top >= 60 && r.bottom <= window.innerHeight })
      // full screen: Esc inside the address box does not leave it, Esc elsewhere does
      await page.getByRole('button', { name: 'Full screen' }).click()
      await page.getByLabel('Address to show on the map').focus()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('button', { name: /Exit full screen/ })).toBeVisible()
      await page.getByTestId('yard-map').hover()
      await page.getByLabel('Address to show on the map').evaluate((el) => (el as HTMLElement).blur())
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Full screen' }).waitFor()
      await page.getByRole('button', { name: 'Full screen' }).click()
      const full = (await page.getByTestId('yard-workspace').boundingBox())!
      expect([full.x, full.y, full.width, full.height]).toEqual([0, 0, 1440, 900])
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Full screen' }).waitFor()
      const back = (await page.getByTestId('yard-workspace').boundingBox())!
      expect(back.width).toBeLessThan(1440)
      // drawing still works at this size
      await drawShape(page, '+ Lawn', 100, 100, 300)
      await page.waitForSelector('[data-testid=yard-totals] >> text=Lawn')
    })

    test('a saved measurement opens fitted to its shapes', async ({ page }, info) => {
      test.skip(info.project.name !== 'iphone-13')
      await mockApi(page)
      await mockYardMaps(page)
      await page.goto('/dev-harness/area-measure-saved')
      await page.waitForSelector('[data-testid=yard-map]')
      await page.waitForFunction(() => !!(window as any).__yardFit)
      expect(await page.evaluate(() => (window as any).__yardFit.pad)).toBeGreaterThan(0)
      // after the fit the photo's real max zoom is asked for and applied (no grey tiles)
      await page.evaluate(() => (window as any).__yardMapObj.emit('idle'))
      await page.waitForFunction(() => ((window as any).__yardMaxReplies || []).length > 0)
      await page.evaluate(() => (window as any).__yardMaxReplies[0]({ status: 'OK', zoom: 17 }))
      expect(await page.evaluate(() => (window as any).__yardZoom)).toBe(17)
      await expect(page.getByText('Front yard').first()).toBeVisible()
      // opening a saved measurement is not "unsaved": Back leaves without asking
      await page.getByRole('link', { name: 'Back', exact: true }).first().click()
      await page.waitForURL('**/dev-harness/yard-card')
    })
  })
})

/** Interactive elements a thumb has to hit. Inline text links inside a sentence are exempt. */
async function smallTargets(page: Page) {
  return page.evaluate(() => {
    const out: string[] = []
    const els = Array.from(document.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]), select, textarea, [role=button]'))
    for (const el of els) {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue
      if (el.tagName === 'A' && el.closest('p, li > span, td')) continue
      if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes((el as HTMLInputElement).type)) continue
      if (r.height < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.innerText || (el as HTMLInputElement).placeholder || el.getAttribute('aria-label') || '').trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`)
    }
    return out
  })
}

async function smallInputText(page: Page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea'))
      .filter((el) => el.getBoundingClientRect().height > 0 && parseFloat(getComputedStyle(el).fontSize) < 16)
      .map((el) => `${el.tagName.toLowerCase()} ${el.getAttribute('name') || el.getAttribute('placeholder') || el.getAttribute('type') || ''} ${getComputedStyle(el).fontSize}`)
  )
}

for (const screen of SCREENS) {
  test.describe(screen.name, () => {
    const variants = [{ name: 'default', run: async () => {} }, ...(screen.states ?? [])]
    for (const v of variants) {
      test(`${screen.name} / ${v.name}`, async ({ page }, info) => {
        await mockApi(page)
        await screen.mock?.(page)
        await page.goto(screen.path)
        await page.waitForSelector(screen.ready, { timeout: 30_000 })
        await v.run(page)
        await page.waitForTimeout(300)

        const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, inner: window.innerWidth }))
        await page.screenshot({ path: `e2e/screenshots/${info.project.name}-${screen.name}-${v.name}.png`, fullPage: true })
        if (widths.scroll > widths.inner) {
          const culprits = await page.evaluate(() => {
            const vw = document.documentElement.clientWidth
            const out: string[] = []
            document.querySelectorAll('body *').forEach((el) => {
              const r = (el as HTMLElement).getBoundingClientRect()
              if (r.right <= vw + 1 || r.width === 0) return
              let p = el.parentElement
              while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return; p = p.parentElement }
              out.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 60)} "${(el.textContent || '').trim().slice(0, 30)}" right=${Math.round(r.right)}`)
            })
            return out.slice(0, 6)
          })
          console.log(`OVERFLOW ${info.project.name} ${screen.name}/${v.name}:\n  ${culprits.join('\n  ')}`)
        }
        const small = await smallTargets(page)
        const smallText = await smallInputText(page)
        if (process.env.REPORT) {
          console.log(`REPORT ${info.project.name} ${screen.name}/${v.name} scroll=${widths.scroll}/${widths.inner} small=${small.length} text=${smallText.length}\n  ${Array.from(new Set([...small.slice(0, 12), ...smallText.slice(0, 6)])).join('\n  ')}`)
          return
        }
        expect(widths.scroll, `page scrolls sideways: scrollWidth ${widths.scroll} > viewport ${widths.inner}`).toBeLessThanOrEqual(widths.inner)
        expect(small, `tap targets under 44px:\n${small.join('\n')}`).toEqual([])
        expect(smallText, `inputs under 16px (iOS zooms on focus):\n${smallText.join('\n')}`).toEqual([])
      })
    }
  })
}

// The crew day page with no signal (2026-12-20, "What if there's no cell service?"): Finish job on Lot 14 with the network off saves on the
// phone (the stop is Done at once, "N saves waiting"); back online the taps go in tap order, each ONCE (pallets → lot done → the clock
// moves to Lot 15), then "All saved".
test('crew day offline / taps queue with no signal, then send once each', async ({ page, context }) => {
  await mockApi(page)
  const posts: Array<{ url: string; tapId: unknown; action?: unknown }> = []
  // Playwright answers page.route mocks even with the context offline, so the mocks drop every call while `offline` (as the phone would).
  let offline = false
  const log = (route: import('@playwright/test').Route) => {
    const r = route.request()
    if (offline) return false
    if (r.method() !== 'GET') {
      const b = JSON.parse(r.postData() || '{}') as Record<string, unknown>
      posts.push({ url: new URL(r.url()).pathname, tapId: b.tapId, action: b.action })
    }
    return true
  }
  await page.route('**/api/crew/day/*/status', (route) => (offline ? route.abort('internetdisconnected') : route.fulfill(json({ active: true }))))
  await page.route('**/api/crew/day/*/clock', (route) => (log(route) ? route.fulfill(route.request().method() === 'GET' ? json(HARNESS_CLOCK_STATE_FLOW_IN) : json({ ok: true, done: 3 })) : route.abort('internetdisconnected')))
  await page.route('**/api/crew/day/*/pallets', (route) => (log(route) ? route.fulfill(json({ ok: true })) : route.abort('internetdisconnected')))
  await page.route('**/api/crew/day/*/stops/*/done', (route) => (log(route) ? route.fulfill(json({ ok: true })) : route.abort('internetdisconnected')))
  await page.goto('/dev-harness/crew-day-flow-running')
  await page.waitForSelector('[data-testid=job-timer]', { timeout: 30_000 })

  await context.setOffline(true)
  offline = true
  await page.getByTestId('finish-job').first().click()
  await page.getByRole('button', { name: 'Used all 10' }).click()
  await page.getByTestId('finish-done').click()
  await page.waitForSelector('[data-testid=done-stop] >> text=Sod — Done')
  const waiting = page.getByTestId('crew-outbox-waiting')
  await waiting.waitFor()
  if (!/saves? waiting — they’ll send when you have signal/.test(await waiting.innerText())) throw new Error(await waiting.innerText())
  const color = await waiting.evaluate((el) => getComputedStyle(el).color)
  if (color !== 'rgb(44, 44, 42)') throw new Error(`banner text must be dark, is ${color}`)
  await page.waitForTimeout(500)
  if (posts.length) throw new Error(`nothing may reach the server with no signal: ${JSON.stringify(posts)}`)
  const queued = await page.evaluate(() => JSON.parse(localStorage.getItem('time-clock-queue') || '{}').state?.pending?.length ?? 0)
  if (queued < 3) throw new Error(`the taps must be saved on the phone (got ${queued})`)

  await context.setOffline(false)
  offline = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.getByTestId('crew-outbox-saved').waitFor({ timeout: 15_000 })
  await page.waitForTimeout(500)
  const order = posts.map((p) => p.url.replace(/^\/api\/crew\/day\/[^/]+/, ''))
  if (JSON.stringify(order) !== JSON.stringify(['/pallets', '/stops/wo-lot-1/done', '/clock'])) throw new Error(`tap order / once each: ${JSON.stringify(order)}`)
  if (new Set(posts.map((p) => p.tapId)).size !== posts.length || posts.some((p) => typeof p.tapId !== 'string')) throw new Error(`each tap carries its own id: ${JSON.stringify(posts)}`)
  // Focus / interval nudges after the send never resend.
  await page.evaluate(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')) })
  await page.waitForTimeout(800)
  if (posts.length !== 3) throw new Error(`a sent tap is never sent again: ${JSON.stringify(posts)}`)
})

// Proposal builder step 3 (roofing type + tear-off question): no sideways scroll, tear-off buttons >= 44px and inside the screen.
// Its own test, not a SCREENS case: the builder's step bar and other controls are older and fail the generic tap-target sweep.
test('proposal-builder / step 3 tear-off buttons fit the phone', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
    role: 'admin', roofingTypes: [{ id: 'rt1', name: 'Asphalt Shingles', price_per_square: 451.2, is_default: true }],
    pricebookItems: [], adders: [], priceLists: [], templates: [], financingPrograms: [],
    measurement: { id: 'm1', total_squares: 11.75, suggested_waste_percent: 12 },
  })))
  await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1&measurement_id=m1')
  await page.getByRole('button', { name: /^Step 3,/ }).click()
  await page.waitForSelector('text=Is this a tear-off job?')
  const yes = page.getByRole('button', { name: /Yes, Tear-off Required/ })
  const no = page.getByRole('button', { name: /No, Overlay\/New/ })
  const vw = page.viewportSize()!.width
  for (const b of [yes, no]) {
    const r = (await b.boundingBox())!
    expect(r.height).toBeGreaterThanOrEqual(43.5)
    expect(r.x).toBeGreaterThanOrEqual(0)
    expect(r.x + r.width).toBeLessThanOrEqual(vw)
  }
  const culprits = await page.evaluate(() => {
    const w = document.documentElement.clientWidth
    const out: string[] = []
    document.querySelectorAll('body *').forEach((el) => {
      const r = (el as HTMLElement).getBoundingClientRect()
      if (r.right <= w + 1 || r.width === 0) return
      let q = el.parentElement
      while (q && q !== document.body) { const o = getComputedStyle(q).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return; q = q.parentElement }
      out.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 70)} "${(el.textContent || '').trim().slice(0, 30)}" right=${Math.round(r.right)}`)
    })
    return out.slice(0, 8)
  })
  expect(culprits, 'elements past the right edge').toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw)
})

/** Fixed/sticky elements (other than the button's own ancestors) whose box covers any part of the button. */
async function fixedOverlapping(page: Page, target: ReturnType<Page['locator']>) {
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(200)
  return target.evaluate((el) => {
    const b = el.getBoundingClientRect()
    const out: string[] = []
    document.querySelectorAll<HTMLElement>('body *').forEach((f) => {
      if (f === el || f.contains(el) || el.contains(f)) return
      const cs = getComputedStyle(f)
      if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') return
      if (!(f.textContent || '').trim() && !f.querySelector('button, a, input, svg')) return // a bare modal backdrop is not a control
      const r = f.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) return
      const w = Math.min(r.right, b.right) - Math.max(r.left, b.left)
      const h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top)
      if (w > 1 && h > 1) out.push(`${f.tagName.toLowerCase()}.${String(f.className).slice(0, 60)} "${(f.textContent || '').trim().slice(0, 30)}" covers ${Math.round(w)}x${Math.round(h)}px`)
    })
    return out
  })
}

test('nothing floating covers the buttons on the sale-credit screen', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/sale-credit')
  await page.waitForSelector('text=Send Agreement')
  await page.waitForTimeout(800)
  // the agreement modal's primary action (Next, then Create & Send Agreement) and its bottom-most field
  const next = page.getByRole('button', { name: 'Next' })
  expect(await fixedOverlapping(page, next), 'fixed elements covering the Next button').toEqual([])
  const lastField = page.locator('input:visible, textarea:visible, select:visible').last()
  expect(await fixedOverlapping(page, lastField), 'fixed elements covering the last field').toEqual([])
})

test('nothing floating covers the buttons on the proposal builder', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
    role: 'admin', roofingTypes: [{ id: 'rt1', name: 'Asphalt Shingles', price_per_square: 451.2, is_default: true }],
    pricebookItems: [], adders: [], priceLists: [], templates: [], financingPrograms: [],
    measurement: { id: 'm1', total_squares: 11.75, suggested_waste_percent: 12 },
  })))
  await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1&measurement_id=m1')
  await page.getByRole('button', { name: /^Step 3,/ }).click()
  await page.waitForSelector('text=Is this a tear-off job?')
  await page.waitForTimeout(800)
  const cont = page.getByRole('button', { name: /Continue to Pricing/ })
  expect(await fixedOverlapping(page, cont), 'fixed elements covering Continue to Pricing').toEqual([])
})

/** A lawn company: not priced from a roof (squaresPricing off), service plans on. Registered after mockApi, so it wins. */
async function asLawnCompany(page: Page) {
  await page.route('**/api/me/effective-permissions', (route) => route.fulfill(json({
    role: 'owner', fullAccess: true, permissions: [],
    flags: { features: { squaresPricing: false, canvassing: false, servicePlans: true, insurance: false, roofMeasure: false }, profile: { id: 'lawn_landscape' } },
  })))
}

async function expectNoSidewaysScroll(page: Page) {
  const vw = page.viewportSize()!.width
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw)
}

// Simple quote (lawn): Customer → price list → Review. No roofing type, tear-off or waste step; email optional; the company's word is "Quote".
// The quantity sheet for an item with quantity breaks, a small-order charge and a coverage (sod: pallets covering 475 sq ft).
test('simple quote (lawn) / quantity sheet: breaks, small order and coverage chips fit the phone', async ({ page }) => {
  await mockApi(page)
  await asLawnCompany(page)
  await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
    role: 'admin', roofingTypes: [],
    pricebookItems: [{ id: 'sod', name: 'Sod pallet', category: 'Sod', unit: 'pallet', unit_price: 200, is_adder: false, adder_category: null, visibility: 'all', quantity_breaks: [{ minQty: 10, price: 195 }], small_order: { belowQty: 5, price: 75, label: 'Small order charge' }, coverage_sqft: 475 }],
    adders: [], priceLists: [], templates: [], financingPrograms: [],
  })))
  await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1')
  await page.waitForSelector('text=Customer Information')
  await page.getByPlaceholder('John Smith').fill('Pat Lee')
  await page.getByPlaceholder('(555) 123-4567').fill('7045550101')
  await page.getByPlaceholder('Start typing the address').fill('12 Oak Ln, Concord NC')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.waitForSelector('text=Pick from your price list')
  await page.getByText('Sod pallet').first().click()
  await page.waitForSelector('[data-testid=item-price-rules-hint]')
  await expect(page.getByTestId('item-price-rules-hint')).toContainText('Small order charge')
  const chip = page.getByRole('button', { name: 'Type sq ft' })
  expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  await chip.click()
  const sqft = page.getByLabel('Area in sq ft')
  await sqft.fill('4200')
  await expect(page.getByText('4,200 sq ft')).toBeVisible()
  expect(await sqft.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16)
  await expectNoSidewaysScroll(page)
})

test('simple quote (lawn) / three steps, email optional, price list first', async ({ page }) => {
  await mockApi(page)
  await asLawnCompany(page)
  await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
    role: 'admin', roofingTypes: [],
    pricebookItems: [{ id: 'p1', name: 'Weekly mowing', category: 'Lawn care', unit: 'visit', unit_price: 45, is_adder: false, adder_category: null, visibility: 'all' }],
    adders: [{ id: 'p2', name: 'Mulch install', category: 'Landscaping', unit: 'each', unit_price: 120, is_adder: true, adder_category: 'Landscaping', visibility: 'all' }],
    priceLists: [], templates: [], financingPrograms: [],
  })))
  await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1')
  await page.waitForSelector('text=Customer Information')
  // The step bar shows only the steps that appear: 1, 2, 3 (no fourth, fifth or sixth).
  await expect(page.getByRole('button', { name: /^Step 3,/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Step 4,/ })).toHaveCount(0)
  await expect(page.getByText('Quote title')).toBeVisible()
  await expect(page.getByText('Email (optional, to email the quote)')).toBeVisible()
  await page.getByPlaceholder('John Smith').fill('Pat Lee')
  await page.getByPlaceholder('(555) 123-4567').fill('7045550101')
  await page.getByPlaceholder('Start typing the address').fill('12 Oak Ln, Concord NC')
  const cont = page.getByRole('button', { name: 'Continue', exact: true })
  await expect(cont).toBeEnabled() // no email typed
  expect((await cont.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  await cont.click()
  await page.waitForSelector('text=Pick from your price list')
  await expect(page.getByText('Select Roofing Type')).toHaveCount(0)
  await expect(page.getByText('tear-off', { exact: false })).toHaveCount(0)
  await expect(page.getByText('will not be itemized')).toHaveCount(0)
  await expect(page.getByText('Weekly mowing')).toBeVisible()
  await expect(page.getByText('Mulch install')).toBeVisible()
  const review = page.getByRole('button', { name: 'Review Quote' })
  expect((await review.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  await expectNoSidewaysScroll(page)
  await review.click()
  await page.getByRole('button', { name: 'Save draft' }).waitFor()
})

// The roofing flow is the same builder: its steps, its required email, its words.
test('simple quote / roofing keeps its six steps and required email', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
    role: 'admin', roofingTypes: [{ id: 'rt1', name: 'Asphalt Shingles', price_per_square: 451.2, is_default: true }],
    pricebookItems: [], adders: [], priceLists: [], templates: [], financingPrograms: [],
    measurement: { id: 'm1', total_squares: 11.75, suggested_waste_percent: 12 },
  })))
  await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1&measurement_id=m1')
  await page.waitForSelector('text=Customer Information')
  await expect(page.getByRole('button', { name: /^Step 6,/ })).toBeVisible()
  await expect(page.getByText('Proposal title')).toBeVisible()
  await page.getByPlaceholder('John Smith').fill('Pat Lee')
  await page.getByPlaceholder('(555) 123-4567').fill('7045550101')
  await page.getByPlaceholder('Start typing the address').fill('12 Oak Ln, Concord NC')
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled() // email still required
})

// The estimating table on a phone: one card per line, the add row, and nothing under 44px or off the side, light and dark.
test('quote builder items (lawn) / line cards, add row and reorder fit the phone', async ({ page }) => {
  await mockApi(page)
  await asLawnCompany(page)
  await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
    role: 'admin', salesTax: { enabled: true, rates: [{ id: 'r1', name: 'Sales tax', percent: 8.25, active: true }], defaultRateIds: ['r1'] }, roofingTypes: [], adders: [], priceLists: [], templates: [], financingPrograms: [],
    pricebookItems: [{ id: 'p1', name: 'Mulch install, double-ground hardwood', category: 'Landscaping', unit: 'yard', unit_price: 85, description: 'Three inches deep in every bed.', is_adder: false, visibility: 'all' }],
    opportunity: { id: 'opp-1', contact_name: 'Pat Lee', contact_phone: '7045550101', address_text: '12 Oak Ln, Concord NC' },
  })))
  await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1')
  await expect(page.getByPlaceholder('John Smith')).toHaveValue('Pat Lee')
  await expect(page.getByRole('heading', { level: 1, name: 'New quote' })).toBeVisible()
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  for (const [name, qty, price] of [['Mulch install, double-ground hardwood', '8.5', ''], ['Clean-up', '3', '62.50'], ['Haul away', '1', '12345.67']]) {
    await page.getByLabel('Line name').fill(name)
    await page.getByLabel('Line quantity').fill(qty)
    if (price) await page.getByLabel('Line price').fill(price)
    await page.getByLabel('Line name').press('Enter')
  }
  await expect(page.getByTestId('item-row')).toHaveCount(3)
  // The add row ends clear of the fixed bar after each line.
  const gap = await page.evaluate(() => document.querySelector('[data-testid=page-bottom-bar]')!.getBoundingClientRect().top - document.querySelector('[data-testid=typed-line]')!.getBoundingClientRect().bottom)
  expect(gap).toBeGreaterThanOrEqual(15)
  await page.getByRole('button', { name: 'Reorder', exact: true }).click()
  await page.getByRole('button', { name: 'Move Haul away up' }).click()
  await expect(page.getByTestId('item-row').nth(1)).toContainText('Haul away')
  await page.getByRole('button', { name: 'Done reordering' }).click()
  await expect(page.getByTestId('builder-total')).toContainText('$14,349.26') // 722.50 + 187.50 + 12,345.67, and 8.25% tax
  await page.getByRole('button', { name: 'Options for Clean-up' }).click()
  await page.getByTestId('chosen-lines').getByLabel('Taxable').locator('visible=true').uncheck()
  await expect(page.getByTestId('item-row').filter({ hasText: 'Clean-up' })).toContainText('Not taxed')
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
    const small = await page.getByTestId('chosen-lines').locator('button:visible, input:not([type=checkbox]):visible, label:visible').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.height < 43.5 || r.right > window.innerWidth }).map((e) => e.getAttribute('aria-label') || e.textContent))
    expect(small, theme).toEqual([])
    await expectNoSidewaysScroll(page)
  }
})

// Real taps and keys over a selected number: what is typed is the whole number, on one row with its price, nothing cut.
for (const width of [320, 375]) {
  test(`quote builder line boxes at ${width}px / real typing replaces the number, quantity and price share a row`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await mockApi(page)
    await asLawnCompany(page)
    await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
      role: 'admin', roofingTypes: [], adders: [], priceLists: [], templates: [], financingPrograms: [], pricebookItems: [],
      opportunity: { id: 'opp-1', contact_name: 'Pat Lee', contact_phone: '7045550101', address_text: '12 Oak Ln, Concord NC' },
    })))
    await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1')
    await expect(page.getByPlaceholder('John Smith')).toHaveValue('Pat Lee')
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByLabel('Line name').fill('Patio pavers')
    await page.getByLabel('Line unit').fill('sq ft')
    await page.getByLabel('Line quantity').fill('8')
    await page.getByLabel('Line price').fill('100')
    await page.getByLabel('Line name').press('Enter')
    const qty = page.getByLabel('Quantity of Patio pavers')
    const rate = page.getByLabel('Rate of Patio pavers')
    const oneRow = async () => {
      const [q, r] = [(await qty.boundingBox())!, (await rate.boundingBox())!]
      expect(Math.abs(q.y - r.y)).toBeLessThan(4)
      expect(r.x).toBeGreaterThan(q.x + q.width)
      // A number box's scrollWidth says nothing, so the digits are measured in its own font against the room inside it.
      const cut = await page.getByTestId('item-row').locator('input[type=number]').evaluateAll((els) => (els as HTMLInputElement[]).map((e) => {
        const cs = getComputedStyle(e)
        const pen = document.createElement('canvas').getContext('2d')!
        pen.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
        return { value: e.value, needs: Math.ceil(pen.measureText(e.value).width), has: Math.floor(e.getBoundingClientRect().width - [cs.paddingLeft, cs.paddingRight, cs.borderLeftWidth, cs.borderRightWidth].reduce((n, v) => n + parseFloat(v), 0)) }
      }).filter((b) => b.needs > b.has))
      expect(cut).toEqual([])
      await expectNoSidewaysScroll(page)
    }
    for (const [box, typed, value] of [[qty, '$1,200', '1200'], [qty, '12000.55', '12000.55'], [rate, '1234.50', '1234.50']] as const) {
      await box.blur()
      await box.tap()
      await page.keyboard.type(typed)
      await expect(box).toHaveValue(value)
      await oneRow()
    }
    await rate.blur()
    await page.getByTestId('item-row').screenshot({ path: `test-results/line-boxes-${width}.png` })
    await expect(page.getByTestId('line-total')).toHaveText('$14,814,678.98')
  })
}

// The Undo after a removal never sits on Total or Continue, so going on cannot put the line back.
for (const width of [320, 375, 768]) {
  test(`quote builder undo at ${width}px / the toast clears the bottom bar`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await mockApi(page)
    await asLawnCompany(page)
    await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
      role: 'admin', roofingTypes: [], adders: [], priceLists: [], templates: [], financingPrograms: [], pricebookItems: [],
      opportunity: { id: 'opp-1', contact_name: 'Pat Lee', contact_phone: '7045550101', address_text: '12 Oak Ln, Concord NC' },
    })))
    await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1')
    await expect(page.getByPlaceholder('John Smith')).toHaveValue('Pat Lee')
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    for (const [name, price] of [['Mulch', '40'], ['Retaining wall', '1000']]) {
      await page.getByLabel('Line name').fill(name)
      await page.getByLabel('Line quantity').fill('1')
      await page.getByLabel('Line price').fill(price)
      await page.getByLabel('Line name').press('Enter')
    }
    await page.getByRole('button', { name: 'Remove Retaining wall' }).click()
    const toastBox = page.locator('[data-sonner-toast]').filter({ hasText: 'Removed: Retaining wall' })
    await expect(toastBox).toBeVisible()
    await page.waitForTimeout(600) // it slides in
    const t = (await toastBox.boundingBox())!
    const bar = (await page.getByTestId('page-bottom-bar').boundingBox())!
    expect(t.y + t.height).toBeLessThanOrEqual(bar.y)
    await page.getByRole('button', { name: /^Review/ }).click()
    await expect(page.getByTestId('builder-total')).not.toContainText('1,0')
    await expectNoSidewaysScroll(page)
  })
}

// A box already showing a number is replaced by what is typed (120 was saved as 0.00120). Real taps and keys only.
test('quote builder money boxes / typing replaces the number that is there', async ({ page }) => {
  await mockApi(page)
  await asLawnCompany(page)
  await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
    role: 'admin', roofingTypes: [], adders: [], priceLists: [], templates: [], financingPrograms: [],
    pricebookItems: [{ id: 'p1', name: 'Mulch install', category: 'Landscaping', unit: 'yard', unit_price: 85, description: '', is_adder: false, visibility: 'all' }],
    opportunity: { id: 'opp-1', contact_name: 'Pat Lee', contact_phone: '7045550101', address_text: '12 Oak Ln, Concord NC' },
  })))
  await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1')
  await expect(page.getByPlaceholder('John Smith')).toHaveValue('Pat Lee')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  const tapAt = async (box: Locator, where: 'right' | 'middle') => {
    await box.scrollIntoViewIfNeeded()
    const size = (await box.boundingBox())!
    await box.tap({ position: { x: where === 'right' ? size.width - 6 : size.width / 2, y: size.height / 2 } })
  }
  // The add row, showing the price list's 85.00.
  await page.getByLabel('Line name').fill('Mulch install')
  await page.getByLabel('Line quantity').fill('1')
  const add = page.getByLabel('Line price')
  await expect(add).toHaveValue('85.00')
  await tapAt(add, 'right')
  await page.keyboard.type('120')
  await expect(add).toHaveValue('120')
  await page.getByRole('button', { name: 'Add line' }).tap()
  const line = page.getByTestId('item-row')
  const rate = page.getByLabel('Rate of Mulch install')
  await expect(rate).toHaveValue('120.00')
  // The line's own price: the right edge, the middle, then the Tab key.
  for (const [where, typed] of [['right', '85'], ['middle', '90']] as const) {
    await tapAt(rate, where)
    await page.keyboard.type(typed)
    await expect(rate).toHaveValue(typed)
    await rate.blur()
    await expect(rate).toHaveValue(`${typed}.00`)
  }
  await tapAt(page.getByLabel('Quantity of Mulch install'), 'right')
  await page.keyboard.type('2')
  await expect(page.getByLabel('Quantity of Mulch install')).toHaveValue('2')
  for (let i = 0; i < 4 && !(await rate.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press('Tab')
  await page.keyboard.type('95')
  await expect(rate).toHaveValue('95')
  await expect(line).toContainText('$190.00')
  // Through the amber link: 0.00 in the box, then 120.
  await rate.blur()
  await tapAt(rate, 'right')
  await page.keyboard.type('0')
  await rate.blur()
  await expect(rate).toHaveValue('0.00')
  await page.getByRole('button', { name: /^Review/ }).tap()
  await page.getByRole('button', { name: 'Price missing: enter a price' }).tap()
  await expect(rate).toBeFocused()
  await page.keyboard.type('120')
  await expect(rate).toHaveValue('120')
  await expect(line).toContainText('$240.00')
  await expect(page.getByTestId('builder-total')).toContainText('$259.80') // with the default 8.25% tax
})

// Unsaved lines: a menu link and the back link ask first; a new step starts at its top.
test('quote builder / unsaved lines ask before leaving, and a step opens at its top', async ({ page }) => {
  await mockApi(page)
  await asLawnCompany(page)
  await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
    role: 'admin', roofingTypes: [], adders: [], priceLists: [], templates: [], financingPrograms: [], pricebookItems: [],
    opportunity: { id: 'opp-1', contact_name: 'Pat Lee', contact_phone: '7045550101', address_text: '12 Oak Ln, Concord NC' },
  })))
  await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1')
  await page.getByPlaceholder('John Smith').press('Enter') // everything needed is there: Enter continues
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Step 2 of 3 · Items')
  for (let i = 1; i <= 5; i++) {
    await page.getByLabel('Line name').fill(`Line ${i}`)
    await page.getByLabel('Line price').fill('10')
    await page.getByLabel('Line price').press('Enter')
  }
  const asked: string[] = []
  page.on('dialog', (d) => { asked.push(d.message()); void d.dismiss() })
  const here = page.url()
  await page.getByTestId('back-link').click()
  await page.getByRole('navigation', { name: 'Main' }).locator('a:visible').first().click()
  expect(asked).toEqual(['This isn’t saved. Leave anyway?', 'This isn’t saved. Leave anyway?'])
  expect(page.url()).toBe(here)
  await page.evaluate(() => window.scrollTo(0, 400))
  await page.getByRole('button', { name: 'Review Quote' }).click()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
})

// The last step's bar: the running total beside Back and Save, down to a 320px phone and with a six-figure total.
for (const [company, price] of [['lawn', 120], ['roofing', 11000]] as const) {
  test(`quote builder last step (${company}) / total and buttons never overlap or cut`, async ({ page }) => {
    await mockApi(page)
    if (company === 'lawn') await asLawnCompany(page)
    await page.route('**/api/proposals/builder**', (route) => route.fulfill(json({
      role: 'admin', roofingTypes: company === 'lawn' ? [] : [{ id: 'rt1', name: 'Asphalt Shingles', price_per_square: price, is_default: true }],
      pricebookItems: [], adders: [], priceLists: [], templates: [], financingPrograms: [],
      ...(company === 'lawn' ? {} : { measurement: { id: 'm1', status: 'completed', total_squares: 11.75, suggested_waste_percent: 12 } }),
      opportunity: { id: 'opp-1', contact_name: 'Pat Lee', contact_email: 'pat@example.com', contact_phone: '7045550101', address_text: '12 Oak Ln, Concord NC' },
    })))
    await page.goto('/dev-harness/proposal-builder?opportunity_id=opp-1')
    await expect(page.getByPlaceholder('John Smith')).toHaveValue('Pat Lee')
    if (company === 'lawn') {
      await page.getByRole('button', { name: 'Continue', exact: true }).click()
      await page.getByLabel('Line name').fill('Clean-up')
      await page.getByLabel('Line price').fill(String(price))
      await page.getByRole('button', { name: 'Add line' }).click()
    } else {
      for (let i = 0; i < 3; i++) await page.getByRole('button', { name: /^Continue/ }).click()
      await page.getByRole('button', { name: /^Continue/ }).click()
    }
    await page.getByRole('button', { name: /^Review / }).click()
    await page.getByRole('button', { name: /^Save / }).waitFor()
    const { width, height } = page.viewportSize()!
    for (const w of [width, 320]) {
      await page.setViewportSize({ width: w, height })
      const bar = page.getByTestId('builder-bar')
      const total = (await bar.getByTestId('builder-total').boundingBox())!
      const boxes = await Promise.all((await bar.getByRole('button').all()).map(async (b) => (await b.boundingBox())!))
      expect(boxes.length, `${w}px`).toBe(2)
      expect(total.x, `${w}px left edge`).toBeGreaterThanOrEqual(15.5)
      let right = total.x + total.width
      for (const b of boxes) {
        expect(b.x, `${w}px overlap`).toBeGreaterThanOrEqual(right)
        expect(Math.min(b.width, b.height), `${w}px tap size`).toBeGreaterThanOrEqual(43.5)
        right = b.x + b.width
      }
      expect(right, `${w}px right edge`).toBeLessThanOrEqual(w)
      expect(await bar.evaluate((el) => Array.from(el.querySelectorAll<HTMLElement>('p, button')).filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent)), `${w}px cut text`).toEqual([])
      await expectNoSidewaysScroll(page)
    }
  })
}

// One "+ New customer" start (lawn): one sheet, three ways to finish, all tappable on a phone.
test('new customer (lawn) / one sheet, three end buttons', async ({ page }) => {
  await mockApi(page)
  await asLawnCompany(page)
  await page.route(/\/api\/ops\/visits(\?.*)?$/, (route) => route.fulfill(json(HARNESS_VISITS)))
  await page.route(/\/api\/service-plans$/, (route) => route.fulfill(json({ ...HARNESS_SERVICE_PLANS, properties: [] })))
  await page.goto('/dev-harness/visits-board')
  await page.getByRole('button', { name: '+ Add service visit' }).click()
  await page.getByRole('button', { name: 'New customer', exact: true }).click()
  await page.waitForSelector('[role=dialog] >> text=Who and where')
  const dialog = page.getByRole('dialog')
  // Lawn never sees door to door / call center as a lead source.
  const options = await dialog.locator('select option').allTextContents()
  expect(options).toContain('Referral')
  expect(options).not.toContain('Door to door')
  expect(options).not.toContain('Call center')
  const vw = page.viewportSize()!.width
  for (const name of ['Save as lead', 'Start a quote', 'Start a plan']) {
    const b = dialog.getByRole('button', { name, exact: true })
    await b.scrollIntoViewIfNeeded()
    const r = (await b.boundingBox())!
    expect(r.height, name).toBeGreaterThanOrEqual(43.5)
    expect(r.x, name).toBeGreaterThanOrEqual(0)
    expect(r.x + r.width, name).toBeLessThanOrEqual(vw)
    await expect(b, name).toBeDisabled() // needs a name first
  }
  for (const input of await dialog.locator('input:visible').all()) {
    expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)), 'inputs >= 16px').toBeGreaterThanOrEqual(16)
  }
  await dialog.getByLabel('Customer name *').fill('Pat Lee')
  await dialog.getByLabel('Street address *').fill('12 Oak Ln')
  await expect(dialog.getByRole('button', { name: 'Start a plan', exact: true })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Start a plan', exact: true }).click()
  await dialog.getByRole('button', { name: 'Start plan', exact: true }).waitFor()
  await expectNoSidewaysScroll(page)
})

// "+ New customer" with the Builder category (property tools on): one button, "Save builder"; no lead / quote / plan buttons; no address needed.
test('new customer (lawn) / Builder: one Save builder button, address optional', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/me/effective-permissions', (route) => route.fulfill(json({
    role: 'owner', fullAccess: true, permissions: [],
    flags: { features: { squaresPricing: false, canvassing: false, servicePlans: true, insurance: false, roofMeasure: false, projectTools: true }, profile: { id: 'lawn_landscape' } },
  })))
  await page.route('**/api/categories', (route) => route.fulfill(json({ categories: HARNESS_CATEGORIES })))
  await page.route(/\/api\/ops\/visits(\?.*)?$/, (route) => route.fulfill(json(HARNESS_VISITS)))
  await page.route(/\/api\/service-plans$/, (route) => route.fulfill(json({ ...HARNESS_SERVICE_PLANS, properties: [] })))
  await page.goto('/dev-harness/visits-board')
  await page.getByRole('button', { name: '+ Add service visit' }).click()
  await page.getByRole('button', { name: 'New customer', exact: true }).click()
  await page.waitForSelector('[role=dialog] >> text=Who and where')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: 'New build' }).click()
  await expect(dialog.getByText('Street address (optional)')).toBeVisible()
  for (const name of ['Save as lead', 'Start a quote', 'Start a plan']) await expect(dialog.getByRole('button', { name, exact: true })).toHaveCount(0)
  const save = dialog.getByRole('button', { name: 'Save builder', exact: true })
  await save.scrollIntoViewIfNeeded()
  const r = (await save.boundingBox())!
  expect(r.height).toBeGreaterThanOrEqual(43.5)
  expect(r.x + r.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await expect(save).toBeDisabled() // needs a name first
  await dialog.getByLabel('Customer name *').fill('D.R. Horton')
  await expect(save).toBeEnabled()
  await expectNoSidewaysScroll(page)
  // Tap Save: the request goes to /api/customers (never /api/leads) and the file opens, even from the Visits board.
  const posts: string[] = []
  await page.route('**/api/leads', (route) => { posts.push('lead'); return route.fulfill(json({ lead_id: 'x' })) })
  await page.route(/\/api\/customers$/, (route) => { posts.push('customer'); return route.fulfill(json({ customerId: 'cust-b', name: 'D.R. Horton', matchedExisting: false }, 201)) })
  // The real Customer File needs a signed-in server session the harness does not have (its server render fails there, which is not what this test is about):
  // the test only proves where the tap goes, so the file's own address is answered with a stub.
  await page.route(/\/c\/cust-b(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body><p>Customer file</p></body></html>' }))
  await save.click()
  await page.waitForURL(/\/c\/cust-b/)
  expect(posts).toEqual(['customer'])
})

// Address typing is Google-assisted, but a form must save with Google absent (no key / blocked / new-construction lot nobody knows).
test('add property / Google absent, the address box is plain and the form still saves', async ({ page }) => {
  await mockApi(page)
  await page.route('**/maps.googleapis.com/**', (route) => route.abort())
  const posted: Record<string, unknown>[] = []
  await page.route(/\/api\/customers\/cust-1\/properties$/, (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    posted.push(route.request().postDataJSON())
    return route.fulfill(json({ property: { ...HARNESS_PROPERTIES[0], id: 'new-prop', address_line1: '77 Brigstock Ln' } }, 201))
  })
  await page.goto('/dev-harness/customer-page-no-deal')
  await page.getByRole('button', { name: '+ Add property' }).first().click()
  const dialog = page.getByRole('dialog')
  const street = dialog.getByLabel('Street address *')
  await street.focus()
  await street.fill('77 Brigstock Ln')
  await page.waitForTimeout(500)
  await expect(dialog.getByRole('listbox')).toHaveCount(0)
  expect(await street.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)), 'street input >= 16px').toBeGreaterThanOrEqual(16)
  await dialog.getByLabel('City').fill('Concord')
  await dialog.getByLabel('State').fill('NC')
  await dialog.getByLabel('ZIP').fill('28025')
  await dialog.getByRole('button', { name: 'Add property', exact: true }).click()
  await expect.poll(() => posted.length).toBe(1)
  expect(posted[0]).toMatchObject({ address_line1: '77 Brigstock Ln', city: 'Concord', state: 'NC', zip: '28025' })
  expect(posted[0]).toMatchObject({ lat: null, lng: null })
})

// Reports home for a service company: billed and collected as two labelled numbers; no roofing KPIs.
test('reports home (lawn) / billed and collected, no roofing numbers', async ({ page }) => {
  await mockApi(page)
  await asLawnCompany(page)
  await page.route('**/api/reports/run', (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const meta = TEMPLATE_META(REPORT_TEMPLATES)
    return route.fulfill(json({ ...meta, datasets: [], overview: { kpis: ['billed', 'collected', 'new-leads'], tiles: ['revenue-by-month', 'ar-aging'] } }))
  })
  await page.goto('/dev-harness/reports-home')
  await page.waitForSelector('text="Billed"')
  await expect(page.getByText('Collected', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Doors knocked')).toHaveCount(0)
  await expect(page.getByText('Inspections set')).toHaveCount(0)
  await expect(page.getByText('(top bar)')).toHaveCount(0)
  await expectNoSidewaysScroll(page)
})

// An open report: it is what the screen shows first, a template's filter is in sight and removable, and printing keeps only the report.
test('reports explore / report first, removable filters, print shows only the report', async ({ page }) => {
  await mockApi(page)
  const specs: Array<{ filters: unknown[] }> = []
  await page.route('**/api/reports/run', (route) => {
    if (route.request().method() === 'GET') return route.fulfill(json({ ...TEMPLATE_META(REPORT_TEMPLATES), datasets: [{ key: 'jobs', label: 'Jobs', description: '', columns: [{ key: 'balance_due', label: 'Balance due', type: 'money' }] }] }))
    specs.push(route.request().postDataJSON().spec)
    return route.fallback()
  })
  await page.goto('/dev-harness/reports-explore?template=ar-aging')
  const title = page.getByRole('heading', { level: 1, name: 'Balance on sold jobs, by age' })
  await expect(title).toBeVisible()
  expect((await title.boundingBox())!.y).toBeLessThan(160)
  await page.getByRole('button', { name: 'Remove filter Balance due over $0.00' }).click()
  await expect.poll(() => specs.at(-1)?.filters.length).toBe(0)
  await page.getByRole('button', { name: 'Reset filters' }).click()
  await expect.poll(() => specs.at(-1)?.filters.length).toBe(1)
  await expectNoSidewaysScroll(page)
  await page.emulateMedia({ media: 'print' })
  await expect(title).toBeVisible()
  await expect(page.getByRole('button', { name: 'Change report' })).toBeHidden()
  await expect(page.getByRole('navigation', { name: 'Reports' })).toBeHidden()
  await expect(page.getByLabel('Dates')).toBeHidden()
})

test('reports explore / Back closes the opened row, then the report', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/reports-explore')
  await openSalesByCloser(page)
  await page.getByRole('button', { name: /^Nathan Hall/ }).first().click()
  const chip = page.getByRole('button', { name: /^Remove filter/ })
  await expect(chip).toBeVisible()
  await page.goBack()
  await expect(chip).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: 'Sales by closer' })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Reports', exact: true })).toBeVisible()
  expect(page.url()).toContain('/dev-harness/reports-explore')
})

// Reports tabs are links: Overview / Forecast / Team Coaching, Forecast survives ?tab=, strip scrolls in its own box.
test('reports tabs / links, active tab, no sideways page scroll', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/reports/run', (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill(json({ ...TEMPLATE_META(REPORT_TEMPLATES), finance: true, forecast: true, role: 'admin' }))
  })
  // Overview only: the Forecast body is not mounted here (its API is not mocked).
  await page.goto('/dev-harness/reports-home')
  const tabs = page.getByRole('navigation', { name: 'Reports sections' })
  await tabs.getByRole('link', { name: 'Team Coaching' }).waitFor()
  await expect(tabs.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page')
  await expect(tabs.getByRole('link', { name: 'Forecast' })).toHaveAttribute('href', '/reports?tab=forecast')
  await expect(tabs.getByRole('link', { name: 'Forecast' })).not.toHaveAttribute('aria-current', 'page')
  await expect(tabs.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/reports')
  await expect(tabs.getByRole('link', { name: 'Team Coaching' })).toHaveAttribute('href', '/reports/coaching')
  for (const l of await tabs.getByRole('link').all()) expect((await l.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await expectNoSidewaysScroll(page)
})

// Reports -> Forecast: linked rows (44px taps, no sideways scroll), the Commercial card and its hint, the real percent of goal.
async function mockForecastMeta(page: import('@playwright/test').Page) {
  await page.route('**/api/reports/run', (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill(json({ ...TEMPLATE_META(REPORT_TEMPLATES), finance: true, forecast: true, role: 'admin' }))
  })
}
const outlook = (label: string, over = {}) => ({ label, start: '2026-12-01', end: '2026-12-31', soFar: 48210, daysLeft: 11, likely: 71400, low: 52300, high: 104800, bestStretch: 118400, pacePerDay: 2100, paceDays: 90, rule: 'pace', widened: null, why: null, goal: { dollars: 90000, from: 'saved' }, workdays: 9, ...over })
const FORECAST_NEXT = { month: '2027-01', label: 'January 2027', goal: { dollars: 90000, from: 'saved' }, workdays: 21, likely: 65100 }
const FORECAST_MONTHS = [41200, 98400, 36100, 88700, 92500, 61200, 84100, 39800, 12400, 48210].map((sold, i) => ({ month: `2026-${String(i + 3).padStart(2, '0')}`, sold, sales: 4 + (i % 5), doors: 1240 - i * 90, sets: 60 - i * 4, sits: 30 - i * 2, quotes: 40 - i }))
const FORECAST = {
  shape: 'field', today: '2026-12-20', canSaveGoal: true, periods: { month: outlook('December 2026'), quarter: outlook('Q4 2026'), year: outlook('2026', { likely: null, low: null, high: null, why: 'too_far' }) }, next: FORECAST_NEXT, months: FORECAST_MONTHS,
  steps: [
    { key: 'doorToSet', rate: 0.031, sample: 1240, days: 90, before: { rate: 0.044, sample: 9800 }, best: { rate: 0.05, sample: 2100, label: 'Apr to Jun' }, move: 'down' },
    { key: 'setToSit', rate: 0.58, sample: 96, days: 180, before: { rate: 0.55, sample: 210 }, best: { rate: 0.61, sample: 88, label: 'Jul to Sep' }, move: 'same' },
    { key: 'sitToSale', rate: 0.2, sample: 60, days: 180, before: { rate: 0.21, sample: 110 }, best: { rate: 0.28, sample: 50, label: 'Apr to Jun' }, move: 'same' },
  ],
  signDays: { now: { days: 14, sample: 16 }, before: { days: 6, sample: 20 } }, averageSale: { value: 15200, sales: 22, days: 180, before: { value: 12100, sales: 24 }, move: 'up', best: null },
  pace: { sales: { now: 0.2, best: null }, doors: { now: 24, best: { perDay: 62, label: 'Apr to Jun' } }, sets: { now: 0.8, best: null }, sits: { now: 0.5, best: null } },
  lookBack: { left: 12, months: 7, averageMiss: 21400, insideRange: 5 }, gaps: { noResult: 41, booked: 380, notInYet: 2, salesNoSit: 6, sales: 46 }, recurring: null,
  deals: { live: [{ key: 'inspected', worth: 8100, chance: 0.12, like: 74, lastTouch: Date.parse('2026-12-18T15:00:00Z'), count: 6 }], quiet: [{ key: 'quiet_claim', worth: null, chance: null, like: 0, lastTouch: Date.parse('2026-09-25T15:00:00Z'), count: 38 }], saidNo: { key: 'said_no', worth: null, chance: null, like: 0, lastTouch: Date.parse('2026-12-19T15:00:00Z'), count: 3 } },
}
const FORECAST_QUOTES = {
  ...FORECAST, shape: 'quotes', steps: [{ key: 'quoteToSale', rate: null, sample: 4, days: null, before: null, best: null, move: null }], signDays: { now: null, before: null }, gaps: { noResult: 0, booked: 0, notInYet: 0, salesNoSit: 0, sales: 0 }, lookBack: null, months: FORECAST_MONTHS.slice(-2),
  periods: { ...FORECAST.periods, month: outlook('December 2026', { soFar: 3190, likely: null, low: null, high: null, bestStretch: null, why: 'few_sales', goal: null }) }, next: { ...FORECAST_NEXT, goal: null, likely: null }, averageSale: { value: null, sales: 2, days: null, before: null, move: null, best: null },
  pace: { sales: { now: 0.1, best: null }, quotes: { now: 0.1, best: null } }, recurring: { plans: 12, perMonth: 4100 }, deals: { live: [{ key: 'quoted', worth: null, chance: null, like: 0, lastTouch: Date.parse('2026-12-18T15:00:00Z'), count: 2 }], quiet: [], saidNo: null },
}
test('reports forecast / the four answers, trying a number, saving only the goal', async ({ page }) => {
  await mockApi(page)
  await mockForecastMeta(page)
  const saved: unknown[] = []
  await page.route('**/api/reports/forecast', (route) => {
    if (route.request().method() !== 'PATCH') return route.fulfill(json(FORECAST))
    saved.push(route.request().postDataJSON())
    return route.fulfill(json({ ok: true, goals: { month: { dollars: 75000, from: 'month' }, quarter: { dollars: 255000, from: 'added_up' }, year: null, next: { dollars: 90000, from: 'saved' } } }))
  })
  let loads = 0
  page.on('request', (r) => { if (r.method() === 'GET' && r.url().endsWith('/api/reports/forecast')) loads++ })
  await page.goto('/dev-harness/reports-home?tab=forecast')
  await expect(page.getByTestId('forecast-headline')).toHaveText("You're at $48,210 with 11 days left. Likely finish: about $71,000. $19,000 short of $90,000.")
  await expect(page.getByText('the range was right 5 of 7 times', { exact: false })).toBeVisible()
  await expect(page.getByTestId('forecast-changed')).toContainText('doors that set an inspection went down to 3.1% from 4.4%')
  // On a phone the full rates sit behind one tap.
  await expect(page.getByText('Falling, was 4.4%')).toBeHidden()
  await page.getByRole('button', { name: 'Your rates, now and before' }).click()
  await expect(page.getByText('Falling, was 4.4%')).toBeVisible()
  const beforeSave = loads
  const quiet = page.getByRole('link', { name: /Insurance agreement signed/ })
  await expect(quiet).toHaveAttribute('href', '/opportunities?forecast=quiet_claim')
  expect((await quiet.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  // Doors for $41,790 at 20%: one better rate halves them at once, and nothing is sent.
  const doors = page.getByRole('row', { name: /Doors knocked/ })
  await expect(doors).toContainText('765')
  await page.getByLabel('Inspections that sign').fill('40%')
  await expect(doors).toContainText('383')
  expect(saved).toEqual([])
  await page.getByLabel('Inspections that sign').fill('0')
  await expect(page.getByText(/nothing gets through/)).toBeVisible()
  await page.getByLabel('Inspections that sign').fill('400%')
  await expect(doors).toContainText('153')
  await page.getByLabel('Goal for December 2026').fill('75,000')
  await expect(page.getByTestId('forecast-headline')).toContainText('$4,000 short of $75,000')
  await page.getByRole('button', { name: 'Save goal' }).click()
  await expect(page.getByText('Saved: $75,000 for December 2026.')).toBeVisible()
  expect(saved).toEqual([{ month: '2026-12', goal: 75000 }])
  expect(loads).toBe(beforeSave)
  await expectNoSidewaysScroll(page)
  await page.getByLabel('Forecast period').selectOption('year')
  await expect(page.getByText(/Too far off to call/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save goal' })).toHaveCount(0)
})
test('reports forecast / a quoting company with little history: no doors, no guess', async ({ page }) => {
  await mockApi(page)
  await mockForecastMeta(page)
  await page.route('**/api/reports/forecast', (route) => route.fulfill(json(FORECAST_QUOTES)))
  await page.goto('/dev-harness/reports-home?tab=forecast')
  await expect(page.getByText(/Not enough sales yet/)).toBeVisible()
  await expect(page.getByText('Recurring plans (12 active)')).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/door|inspection/i)
  await expectNoSidewaysScroll(page)
})
test('reports forecast / a company with builders and plans: the parts, builder work on its own, plans on their own', async ({ page }) => {
  await mockApi(page)
  await mockForecastMeta(page)
  const part = (key: string, label: string, amount: number, sales: number, likely: number | null = null) => ({ key, label, amount, sales, likely })
  const month = { types: [part('residential', 'Residential', 9200, 7, 14100), part('commercial', 'Commercial', 6400, 2), part('not_set', 'Not set', 900, 1)], accounts: [part('new', 'New accounts', 11300, 6), part('existing', 'Existing customers', 5200, 4)], builder: { amount: 21450, jobs: 9, unpriced: 2 } }
  const nothing = { types: null, accounts: null, builder: null }
  await page.route('**/api/reports/forecast', (route) => route.fulfill(json({
    ...FORECAST_QUOTES, periods: { ...FORECAST_QUOTES.periods, month: outlook('December 2026', { soFar: 16500, likely: null, low: null, high: null, bestStretch: null, why: 'short_history', goal: null }) },
    recurring: { plans: 38, perMonth: 7900, started: { plans: 4, perMonth: 760 }, ended: { plans: 1, perMonth: 140 } }, split: { periods: { month, quarter: nothing, year: nothing }, typeNames: ['Residential', 'Commercial', 'Builder'], noTypes: false },
  })))
  await page.goto('/dev-harness/reports-home?tab=forecast')
  const card = page.getByTestId('forecast-split')
  await expect(card).toContainText('Not set')
  await expect(card.getByText('Sold so far')).toHaveCount(2)
  const left = page.getByTestId('forecast-not-in-sold')
  await expect(left).toContainText('Builder work (9 lot jobs)$21,450')
  await expect(left).toContainText('Lot jobs with no price yet2')
  await expect(left).toContainText('Started this month (4)$760 a month')
  await expect(left).toContainText('Ended this month (1)$140 a month')
  await expectNoSidewaysScroll(page)
  // A period with nothing to tell apart keeps only the plans.
  await page.getByLabel('Forecast period').selectOption('quarter')
  await expect(card.getByText('Sold so far')).toHaveCount(0)
  await expect(card).toContainText('Recurring plans (38 active)')
})
test('reports forecast / a new company with nothing sold: says what it needs', async ({ page }) => {
  await mockApi(page)
  await mockForecastMeta(page)
  const nothing = { types: null, accounts: null, builder: null }
  await page.route('**/api/reports/forecast', (route) => route.fulfill(json({ ...FORECAST_QUOTES, months: [], recurring: null, deals: { live: [], quiet: [], saidNo: null }, periods: { ...FORECAST_QUOTES.periods, month: outlook('December 2026', { soFar: 0, likely: null, low: null, high: null, bestStretch: null, why: 'few_sales', goal: null }) }, split: { periods: { month: nothing, quarter: nothing, year: nothing }, typeNames: ['Residential', 'Commercial', 'Builder'], noTypes: false } })))
  await page.goto('/dev-harness/reports-home?tab=forecast')
  await expect(page.getByTestId('forecast-split')).toContainText('Nothing sold yet')
  await expect(page.getByTestId('forecast-split')).toContainText('Residential, Commercial, Builder')
  await expectNoSidewaysScroll(page)
})
test('reports forecast / a failed answer shows a message, not a blank page', async ({ page }) => {
  await mockApi(page)
  await mockForecastMeta(page)
  await page.route('**/api/reports/forecast', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'x' }) }))
  await page.goto('/dev-harness/reports-home?tab=forecast')
  await expect(page.getByText("Couldn't load the forecast")).toBeVisible()
})

/** Team Coaching → Crews with made-up crews; light and dark, nothing off the side, 44px to tap. */
async function openCrews(page: Page, crews: unknown) {
  await mockApi(page)
  await page.route('**/api/coaching/crews', (route) => route.fulfill(json({ crews })))
  await page.goto('/dev-harness/reports-coaching-crews')
}
async function crewScreenFits(page: Page) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
    const small = await page.locator('main button:visible, main a:visible, main summary:visible').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.height < 43.5 || r.right > window.innerWidth + 0.5 }).map((e) => e.textContent))
    expect(small, theme).toEqual([])
    await expectNoSidewaysScroll(page)
  }
}
test('team coaching / crews: the list, then one crew card in words, never a letter', async ({ page }) => {
  await openCrews(page, CREW_COACHING.mowing)
  await expect(page.getByText('Behind pace').first()).toBeVisible()
  await crewScreenFits(page)
  await page.getByRole('button', { name: /Mowing crew 2/ }).click()
  await expect(page.getByTestId('crew-pace')).toContainText('About 28 expected for this size.')
  await expect(page.getByTestId('crew-why')).toContainText('Same size lawns')
  await expect(page.getByTestId('crew-step')).toContainText('Work on this')
  // The same order as a person's card: what to do first, its working folded.
  expect((await page.getByTestId('crew-step').boundingBox())!.y).toBeLessThan((await page.getByTestId('crew-pace').boundingBox())!.y)
  await expect(page.getByTestId('crew-step').getByText('How this is worked out')).toBeVisible()
  await expect(page.getByText(/^Expected time:/)).toBeHidden()
  await crewScreenFits(page)
})
test('team coaching / crews: one soft wash crew opens on its card; a missing size says what to add', async ({ page }) => {
  await openCrews(page, CREW_COACHING.washBigger)
  await expect(page.getByTestId('crew-why')).toContainText('For their size this crew was right on pace.')
  await expect(page.getByTestId('crew-step')).toContainText('Keep doing this')
  await crewScreenFits(page)
  await openCrews(page, CREW_COACHING.noSize)
  await expect(page.getByTestId('crew-needs-size')).toContainText('add the lawn size to these')
  await page.getByText('Show which').click()
  await crewScreenFits(page)
})

const COACH_COUNTS = { sets: 0, booked: 6, sits: 4, sales: 1 }
const COACH_REP = { id: 'r1', name: 'Alex Field', role: 'rep', close: { rate: 0.2, sample: 60, days: 180 }, workOn: { label: 'Close rate', rank: 0, task: true, note: null }, totals: COACH_COUNTS, buckets: [{ label: 'Nov 26', sets: 0, booked: 14, sits: 9, sales: 3 }, { label: 'Dec 26', ...COACH_COUNTS, soFar: true }], team_id: null, region_id: null, region_name: null }
const COACH_MONTH = {
  kind: 'closer', shape: 'field', words: { sets: 'Sets', sits: 'Sits', visits: 'Inspections' }, compared: ['team'], fewer: null, freshForMs: 600000, next: { label: 'January 2027', workdays: 21 }, rates: { setToSit: { rate: 0.7, sample: 40 }, sitToSale: { rate: 0.2, sample: 30 } }, outlook: { likely: 3, high: 6, bestStretch: 6 }, best: { sits: { count: 24, label: 'June' } }, oddSales: { noResult: 0, earlier: 0 }, salesNoSit: 0, month: { label: 'December 2026', daysLeft: 11, workdays: 9, counts: COACH_COUNTS, quotes: 0, doors: 0 }, lately: { days: 90, counts: { sets: 0, booked: 40, sits: 30, sales: 6 }, quotes: 0, doors: 0 },
  sold: { soFar: 14200, likely: 31000, low: 14200, high: 52000, why: null, tested: { months: 6, averageMiss: 9400 } }, thin: [], empty: false, goal: null, ahead: null, watch: null, seesTeam: true, same: { sitToSale: ['past'] }, sells: true, newHere: false, ownBooked: 9, fedBySetters: false, teamRates: {}, doneSoFar: 30, unsaved: 0, noSits: false, salesCounted: 6, sisuGoal: false, setsPerWeek: null,
  step: { key: 'sitToSale', against: 'team', now: { value: 0.2, sample: 30, days: 90 }, then: { value: 0.45, sample: 100, days: 90 }, gain: { count: 2.5, of: 'sales', dollars: 30000 } },
}
async function openCoachedRep(page: Page, month: unknown, id = COACH_REP.id) {
  await mockApi(page)
  await page.route('**/api/coaching/trend**', (route) => route.fulfill(json({ members: [{ ...COACH_REP, id }], team: { totals: COACH_COUNTS, buckets: COACH_REP.buckets }, regions: {} })))
  await page.route('**/api/coaching/goals**', (route) => route.fulfill(json({ goals: { annual_income_goal: 96000, avg_deal_value: 16000, close_rate_override: null, stick_rate_override: null }, commissionRate: 10 })))
  await page.route('**/api/coaching/forecast**', (route) => route.fulfill(json(month)))
  await page.goto('/dev-harness/reports-coaching')
  await page.getByRole('button', { name: /Alex Field/ }).click()
}
test('team coaching / one closer: the month, the goal and the one step to coach', async ({ page }) => {
  await openCoachedRep(page, COACH_MONTH)
  await expect(page.getByTestId('coach-month')).toHaveText('Sold $14,200 so far this month, with 11 days left.')
  await expect(page.getByText('Likely finish')).toBeVisible()
  await expect(page.getByText('$31,000', { exact: true })).toBeVisible()
  await expect(page.getByText('4 to go, from the $96,000 income goal below, at $1,600 a sale')).toBeVisible()
  await expect(page.getByTestId('coach-step')).toContainText('Coach this: Close rate')
  await expect(page.getByTestId('coach-say')).toHaveText('20% of sits end in a sale. The rest of the team: 45%. Sit in on their next two inspections and see where the sale stops.')
  await expect(page.getByText('Dec 26 so far')).toBeVisible()
  // The hints in the two rate boxes fit.
  for (const box of await page.getByPlaceholder('Own rate').all()) expect(await box.evaluate((e: HTMLInputElement) => { const c = document.createElement('canvas').getContext('2d')!; const s = getComputedStyle(e); c.font = s.font; return c.measureText(e.placeholder).width + parseFloat(s.paddingLeft) + parseFloat(s.paddingRight) <= e.clientWidth })).toBe(true)
  // The working stays closed until asked for; the advice stands above the month.
  await expect(page.getByText('($30,000)')).toBeHidden()
  await page.getByText('How this is worked out').click()
  await expect(page.getByText('($30,000)')).toBeVisible()
  const top = async (id: string) => (await page.getByTestId(id).boundingBox())!.y
  expect(await top('coach-step')).toBeLessThan(await top('coach-month'))
  await expectNoSidewaysScroll(page)
})
test('team coaching / far from the goal at the end of a month: one number for this week, the chain folded', async ({ page }) => {
  await openCoachedRep(page, {
    ...COACH_MONTH, month: { ...COACH_MONTH.month, daysLeft: 1, workdays: 1, counts: { sets: 1, booked: 1, sits: 0, sales: 2 } }, lately: { days: 90, counts: { sets: 6, booked: 9, sits: 7, sales: 6 }, quotes: 0, doors: 0 },
    rates: { setToSit: { rate: 0.6, sample: 90 }, sitToSale: { rate: 0.25, sample: 60 } }, outlook: { likely: 2, high: 2, bestStretch: 2 }, best: { sits: { count: 14, label: 'June' } }, oddSales: { noResult: 1, earlier: 1 }, salesNoSit: 2,
    sold: { soFar: 31400, likely: null, low: null, high: null, why: 'no_better', tested: null }, step: null, compared: ['past'],
  })
  const box = page.getByTestId('coach-step')
  await expect(box).toContainText('Coach this: Booked inspections')
  await expect(page.getByTestId('coach-say')).toHaveText('This week: book 2 inspections. They have been averaging 0.7 a week. This is a first step toward the goal.')
  await expect(page.getByText('from about 31 booked inspections')).toBeHidden()
  await page.getByText('How this is worked out').click()
  await expect(box).toContainText('January: 5 sales takes about 19 sits (4.5 a week), from about 31 booked inspections.')
  await expect(box).toContainText('That uses their 27% close rate, counting 2 sales with no inspection saved.')
  await expect(page.getByText('1 sale had no inspection result saved; 1 came from an inspection in an earlier month.')).toBeVisible()
  await expect(page.getByText('What it takes')).toHaveCount(0)
  await expectNoSidewaysScroll(page)
})
test('team coaching / the table: closers and setters apart, what to work on, a dash when it is too early', async ({ page }) => {
  await mockApi(page)
  const thin = { ...COACH_REP, id: 'r2', name: 'Sam New', close: { rate: null, sample: 6, days: null }, workOn: { label: 'First 20 sits', rank: 2, task: true, note: null } }
  const setter = { ...COACH_REP, id: 'r3', name: 'Kai Setter', setter: true, workOn: { label: 'Going well', rank: 4, task: false, note: null } }
  await page.route('**/api/coaching/trend**', (route) => route.fulfill(json({ members: [thin, COACH_REP, setter], team: { totals: COACH_COUNTS, buckets: COACH_REP.buckets, close: COACH_REP.close }, regions: {} })))
  await page.goto('/dev-harness/reports-coaching')
  await expect(page.getByRole('button', { name: /Alex Field/ })).toContainText(/Close rate\s*20%/)
  await expect(page.getByRole('button', { name: /Alex Field/ })).toContainText('Work on')
  await expect(page.getByRole('button', { name: /Sam New/ })).toContainText(/Close rate\s*—/)
  // Who needs help first; a setter apart, with no close rate.
  expect((await page.getByRole('list', { name: 'Closers' }).getByRole('button').allInnerTexts()).map((x) => x.match(/Alex|Sam/)![0])).toEqual(['Alex', 'Sam'])
  await expect(page.getByRole('list', { name: 'Setters' })).not.toContainText('Close rate')
  await expect(page.getByText('12 of 60 sits signed, last 180 days')).toBeVisible()
  await expect(page.getByText('Close rate looks back up to a year, not just the dates above.')).toBeVisible()
  await expectNoSidewaysScroll(page)
})
const COACH_FAR = { step: null, compared: ['past'], month: { ...COACH_MONTH.month, daysLeft: 1, workdays: 1 }, outlook: { likely: null, high: null, bestStretch: 1 } }
test('team coaching / far from the goal: a setter is told in inspections set', async ({ page }) => {
  const box = page.getByTestId('coach-step')
  await openCoachedRep(page, { ...COACH_MONTH, ...COACH_FAR, kind: 'setter', sold: null, lately: { days: 90, counts: { sets: 24, booked: 24, sits: 14, sales: 3 }, quotes: 0, doors: 1100 }, rates: { ...COACH_MONTH.rates, doorToSet: { rate: 0.025, sample: 3000 } }, best: { sets: { count: 18, label: 'June' } } })
  await expect(box).toContainText('Coach this: Inspections set')
  await expect(page.getByTestId('coach-say')).toContainText('This week: set 3 inspections.')
  await expect(box).not.toContainText('$')
  await expectNoSidewaysScroll(page)
})
test('team coaching / far from the goal: a company that quotes is told in quotes', async ({ page }) => {
  const box = page.getByTestId('coach-step')
  await openCoachedRep(page, { ...COACH_MONTH, ...COACH_FAR, shape: 'quotes', words: { sets: 'Estimate visits set', sits: 'Visits done', visits: 'Estimate visits' }, month: { ...COACH_FAR.month, quotes: 3 }, lately: { days: 90, counts: COACH_MONTH.lately.counts, quotes: 12, doors: 0 }, rates: { quoteToSale: { rate: 0.4, sample: 50 } }, best: { quotes: { count: 9, label: 'May' } } })
  await expect(box).toContainText('Coach this: Quotes sent')
  await expect(box).not.toContainText(/inspection|door/i)
  await expectNoSidewaysScroll(page)
})
test('team coaching / far from the goal: a rep on their own page reads "your"', async ({ page }) => {
  const box = page.getByTestId('coach-step')
  // The harness signs in as u1: their own row reads "your".
  await openCoachedRep(page, { ...COACH_MONTH, ...COACH_FAR, rates: { setToSit: { rate: 0.6, sample: 90 }, sitToSale: { rate: 0.25, sample: 60 } }, salesNoSit: 2, lately: { days: 90, counts: { sets: 6, booked: 9, sits: 7, sales: 6 }, quotes: 0, doors: 0 }, best: { sits: { count: 14, label: 'June' } } }, 'u1')
  await expect(box).toContainText('Work on this: Booked inspections')
  await expect(box).toContainText('This week: book 2 inspections. You have been averaging 0.7 a week.')
  await expect(box).not.toContainText(/\btheir\b/i)
  await expectNoSidewaysScroll(page)
})
const COACH_SELF_GEN = { ...COACH_MONTH, ...COACH_FAR, noSits: true, compared: [], salesNoSit: 7, salesCounted: 9, oddSales: { noResult: 2, earlier: 0 }, month: { ...COACH_FAR.month, counts: { sets: 0, booked: 0, sits: 0, sales: 2 }, quotes: 4, doors: 96 }, rates: { setToSit: { rate: null, sample: 1 }, sitToSale: { rate: null, sample: 0 }, quoteToSale: { rate: null, sample: 6 } }, best: { sales: { count: 3, label: 'June', doors: 310 } }, lately: { days: 90, counts: { sets: 0, booked: 0, sits: 0, sales: 4 }, quotes: 6, doors: 514 } }
test('team coaching / sells without inspections: planned in sales and doors, no sits asked for', async ({ page }) => {
  await openCoachedRep(page, COACH_SELF_GEN)
  const box = page.getByTestId('coach-step')
  await expect(box).toContainText('Coach this: Doors')
  await expect(page.getByTestId('coach-say')).toHaveText('This week: knock 48 doors. They have been averaging 40 a week.')
  await expect(page.getByText('Most of their sales come without an inspection, so this plan counts doors and sales.')).toBeVisible()
  await expect(box).toContainText('January: 5 sales, about 1.2 a week.')
  await expect(box).not.toContainText(/\bsits?\b|Too few|Type/)
  await expect(page.getByText(/no inspection result saved/)).toHaveCount(0)
  await expectNoSidewaysScroll(page)
})
test('team coaching / sells without inspections, with enough quotes: planned on quotes', async ({ page }) => {
  await openCoachedRep(page, { ...COACH_SELF_GEN, rates: { ...COACH_SELF_GEN.rates, quoteToSale: { rate: 0.4, sample: 25 } }, best: { quotes: { count: 9, label: 'May' } }, lately: { ...COACH_SELF_GEN.lately, quotes: 14 } })
  const box = page.getByTestId('coach-step')
  await expect(box).toContainText('Coach this: Quotes sent')
  await expect(box).toContainText('That uses their 40% approval rate.')
  await expect(page.getByText('Most of their sales come without an inspection, so this plan counts quotes.')).toBeVisible()
  await expectNoSidewaysScroll(page)
})
test('team coaching / many sales with no inspection saved: the sits are a range', async ({ page }) => {
  await openCoachedRep(page, { ...COACH_MONTH, ...COACH_FAR, rates: { setToSit: { rate: 0.6, sample: 90 }, sitToSale: { rate: 0.2, sample: 40 } }, salesNoSit: 8, salesCounted: 16, best: {}, lately: { days: 90, counts: { sets: 6, booked: 9, sits: 7, sales: 6 }, quotes: 0, doors: 0 } })
  const box = page.getByTestId('coach-step')
  await expect(box).toContainText('takes about 15 to 25 sits (3.6 to 6 a week), from about 25 to 42 booked inspections.')
  await expect(box).toContainText('The low number counts 8 sales with no inspection saved; the high one leaves them out.')
  await expectNoSidewaysScroll(page)
})
test('team coaching / a new setter: their first 20, no money', async ({ page }) => {
  await openCoachedRep(page, { ...COACH_MONTH, kind: 'setter', sold: null, step: null, compared: [], newHere: true, doneSoFar: 9, thin: [{ key: 'setToSit', sample: 8 }], rates: { setToSit: { rate: null, sample: 8 }, sitToSale: { rate: null, sample: 6 } } })
  await expect(page.getByTestId('coach-say')).toHaveText('9 of their first 20 inspections set. 11 to go.')
  await expect(page.getByTestId('coach-month')).not.toContainText('$')
  await expect(page.getByTestId('coach-step')).not.toContainText('$')
  await expectNoSidewaysScroll(page)
})

test('nav shows the company name as text when it has no logo, never ARX', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/nav')
  await page.waitForSelector('text=Page content')
  await expect(page.locator('header a', { hasText: 'Summit Lawn Care' })).toBeVisible()
  await expect(page.locator('img[src*="arx-shield"]')).toHaveCount(0)
  await expect(page.getByText('ARX CRM')).toHaveCount(0)
  await expectNoSidewaysScroll(page)
})

test('top bar fits the phone with a wide company logo and + Partner', async ({ page }) => {
  await mockApi(page)
  // a 4:1 company logo served by the API (logo only, no name text, no ARX shield)
  const wide = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="150"><rect width="600" height="150" fill="#333"/></svg>')
  await page.route('**/api/me/effective-permissions', (route) => route.fulfill(json({ role: 'owner', fullAccess: true, permissions: [], org: { name: 'Summit Lawn Care', logoHref: wide, logoDarkHref: wide } })))
  await page.goto('/dev-harness/nav')
  await page.waitForSelector('text=Page content')
  await expect(page.locator('header a img')).toHaveAttribute('alt', 'Summit Lawn Care')
  await expect(page.locator('img[src*="arx-shield"]')).toHaveCount(0)
  await page.waitForTimeout(300)
  const vw = page.viewportSize()!.width
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw)
})

// Job profit's "unreviewed" opens the job here (?fix=unreviewed_costs): Money tab, the first line waiting, below the tab bar.
test('job page / unreviewed costs: lands on the first line waiting, Approve in view', async ({ page }) => {
  await mockApi(page)
  await mockJob0037(page)
  const costLines = Array.from({ length: 16 }, (_, i) => ({ id: `c${i}`, description: i === 6 ? 'Dumpster swap and haul-off for the detached garage tear-off' : `Cost line ${i + 1}`, amount: 120, cost_type: 'material', status: 'active', approved: i < 6 }))
  // Slow on purpose: the card used to appear after the page had stopped looking for it.
  await page.route('**/api/ops/jobs/*/cost-lines*', async (route) => { await new Promise((r) => setTimeout(r, 4000)); await route.fulfill(json({ costLines, attachmentCounts: {} })) })
  await page.route('**/api/needs-you/fix*', (route) => route.fulfill(json({ open: ['unreviewed_costs'], checked: ['unreviewed_costs'] })))
  await page.goto('/dev-harness/job-page?fix=unreviewed_costs')
  const first = page.locator('li[data-fix="unreviewed_costs"]').first()
  await expect(first).toHaveAttribute('data-fix-on', 'open', { timeout: 30_000 })
  await expect(page.locator('#job-tab-money')).toHaveAttribute('aria-selected', 'true')
  await expect(first).toContainText('Dumpster swap')
  const approve = first.getByRole('button', { name: 'Pending — Approve' })
  await expect(approve).toBeInViewport({ ratio: 1 })
  const bar = (await page.getByTestId('job-tabs').boundingBox())!
  await expect.poll(async () => (await first.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1)
  expect((await approve.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  await page.screenshot({ path: `test-results/unreviewed-${test.info().project.name}.png` })
  // A tablet gets the table: the tab bar is still two rows, the label stays under it and Approve is a real tap target.
  await page.setViewportSize({ width: 768, height: 800 })
  await page.reload()
  const spot = page.locator('div[data-fix="unreviewed_costs"]').first()
  await expect(spot).toHaveAttribute('data-fix-on', 'open', { timeout: 30_000 })
  const button = spot.getByRole('button', { name: 'Pending — Approve' })
  await expect(button).toBeInViewport({ ratio: 1 })
  const tabs = (await page.getByTestId('job-tabs').boundingBox())!
  await expect.poll(async () => (await spot.boundingBox())!.y).toBeGreaterThanOrEqual(tabs.y + tabs.height - 1)
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  await page.screenshot({ path: `test-results/unreviewed-tablet-${test.info().project.name}.png` })
})

// Roofing-words crawl: screens a lawn company opens must not say any roofing / ARX word (the static guard is
// scripts/roofing-words-ratchet.mjs; this is the rendered counterpart). Fixtures are lawn-safe on these screens.
const LAWN_CRAWL: Array<{ name: string; path: string; ready: string }> = [
  // The job page (replaces the deleted job-documents banner case; the job page is the only body since 2026-12-02).
  { name: 'job-page-lawn', path: '/dev-harness/job-page-lawn', ready: 'text=26-0042' },
  { name: 'custom-fields-admin', path: '/dev-harness/custom-fields-admin', ready: 'text=Payment terms' },
  { name: 'checkups', path: '/dev-harness/checkups', ready: 'text=6-month inspection' },
]
const LAWN_FORBIDDEN = (require('../scripts/roofing-terms.cjs') as { SCREEN_TERMS: RegExp }).SCREEN_TERMS // the guard's one list, minus place names (customer addresses)
for (const screen of LAWN_CRAWL) {
  test(`lawn crawl / ${screen.name} says no roofing or ARX word`, async ({ page }) => {
    await mockApi(page)
    await SCREENS.find((s) => s.name === screen.name)?.mock?.(page) // the screen's own fixtures, then the lawn company over them
    await asLawnCompany(page)
    // A lawn company's job history and costs hold its own trades, not the roofing fixture's.
    if (screen.name === 'job-page-lawn') await page.route('**/api/ops/jobs/*/history*', (route) => route.fulfill(json({ entries: [{ id: 'h1', source: 'status', at: '2026-11-23T21:12:00Z', by: 'Dana Whitfield', lines: ['Status: Sold → Scheduled'], note: null }], hasMore: false, startsAt: '2026-11-20T12:00:00Z' })))
    if (screen.name === 'job-page-lawn') await page.route('**/cost-lines*', (route) => route.fulfill(json({ costLines: [{ id: 'c1', description: 'Sod and fertilizer', amount: 420, cost_type: 'material', approved: true }], summary: { total: 420, materials: 420, labor: 0, other: 0, lineCount: 1 } })))
    await page.goto(screen.path)
    await page.waitForSelector(screen.ready, { timeout: 30_000 })
    await page.waitForTimeout(400)
    let text = await page.locator('body').innerText()
    // innerText skips hidden tabs: the job page is read one tab at a time, so every section is still crawled.
    if (screen.name === 'job-page-lawn') for (const key of ['crews', 'materials', 'money', 'files', 'notes'] as const) {
      const tab = page.locator(`#job-tab-${key}`)
      if (!(await tab.count())) continue
      await openJobTab(page, key)
      await page.waitForTimeout(600)
      text += `\n${await page.locator('body').innerText()}`
    }
    const hit = text.match(LAWN_FORBIDDEN)
    if (hit) throw new Error(`${screen.name} (lawn) shows "${hit[0]}" near: ${text.slice(Math.max(0, hit.index! - 40), hit.index! + 60).replace(/\s+/g, ' ')}`)
  })
}


// Task sheet (switch `reminders`): opens as a full-height sheet on a phone; the default view is one text box + For + day chips +
// Save (time / private behind "More options"); every control is a real tap target, inputs are 16px+, the creator sees Done and Edit
// on their own task, Enter saves with the defaults (me, today), and nothing scrolls sideways.
test('remind sheet / phone: tap targets, 16px inputs, Done for the creator, sets a reminder', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/me/effective-permissions', (route) => route.fulfill(json({
    role: 'sales_rep', fullAccess: false, permissions: [],
    flags: { features: { servicePlans: true, reminders: true }, profile: { id: 'lawn_landscape' } },
  })))
  const posted: Array<Record<string, unknown>> = []
  await page.route('**/api/reminders**', async (route) => {
    if (route.request().method() === 'POST') {
      posted.push(JSON.parse(route.request().postData() || '{}'))
      return route.fulfill(json({ reminder: { id: 'r2' } }, 201))
    }
    return route.fulfill(json({ today: '2026-11-10', seesAll: false, meId: 'u1', canMakeVisit: true, reminders: [{ id: 'r1', body: 'Call about the sprinkler quote', dueOn: '2026-11-11', assigneeId: 'u3', assigneeName: 'Riley Ops', createdById: 'u1', createdByName: 'Me', jobId: null, customerId: 'cust-1' }] }))
  })
  await page.goto('/dev-harness/remind')
  const open = page.getByRole('button', { name: /^\+ Task/ })
  await open.waitFor()
  await open.click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  // Simple by default: no time, length or Private until "More options".
  await expect(dialog.getByLabel('Time (optional)')).toHaveCount(0)
  await expect(dialog.getByText('Private', { exact: true })).toHaveCount(0)
  // The creator can finish (and edit) a task they made for someone else.
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Edit' })).toBeVisible()
  // A customer reminder offers "Make a visit" (service plans on + may edit visits): a full-size tap target.
  await expect(dialog.getByRole('button', { name: 'Make a visit' })).toBeVisible()
  const vw = page.viewportSize()!.width
  for (const b of await dialog.getByRole('button').all()) {
    const r = (await b.boundingBox())!
    const label = (await b.textContent()) || (await b.getAttribute('aria-label')) || 'button'
    expect(r.height, `${label} height`).toBeGreaterThanOrEqual(43.5)
    expect(r.x, `${label} left`).toBeGreaterThanOrEqual(0)
    expect(r.x + r.width, `${label} right`).toBeLessThanOrEqual(vw)
  }
  for (const input of await dialog.locator('input:visible, select:visible').all()) {
    expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)), 'inputs >= 16px').toBeGreaterThanOrEqual(16)
  }
  // Just text + Enter: for me, due today.
  await dialog.getByLabel('What needs doing?').fill('Check the gate latch')
  await dialog.getByLabel('What needs doing?').press('Enter')
  await expect.poll(() => posted.length).toBe(1)
  expect(posted[0]).toMatchObject({ body: 'Check the gate latch', customerId: 'cust-1', assigneeId: 'u1', dueOn: '2026-11-10' })
  // The sheet closes on a save (owner, 2026-12-23); opened again it is empty. "Pick a day" sets another day.
  await expect(dialog).toHaveCount(0)
  await open.click()
  await expect(dialog.getByLabel('What needs doing?')).toHaveValue('')
  await dialog.getByLabel('What needs doing?').fill('Order parts')
  await dialog.getByRole('button', { name: 'Pick a day' }).click()
  await dialog.getByLabel('Day', { exact: true }).fill('2026-11-12')
  await dialog.getByRole('button', { name: 'Save task' }).click()
  await expect.poll(() => posted.length).toBe(2)
  expect(posted[1]).toMatchObject({ body: 'Order parts', customerId: 'cust-1', assigneeId: 'u1', dueOn: '2026-11-12' })
  await expect(dialog).toHaveCount(0)
  await expectNoSidewaysScroll(page)
  await open.click()
  await dialog.waitFor()
  // "Make a visit" opens the one-off visit sheet filled in from the reminder, and the save names the reminder.
  const visits: Array<Record<string, unknown>> = []
  await page.route('**/api/customers/cust-1/service-plans', (route) => route.fulfill(json(HARNESS_SERVICE_PLANS)))
  await page.route('**/api/ops/visits', async (route) => {
    visits.push(JSON.parse(route.request().postData() || '{}'))
    return route.fulfill(json({ visitId: 'v1', workOrderNumber: 'WO-00001', date: '2026-11-11', reminderDone: true }, 201))
  })
  await dialog.getByRole('button', { name: 'Make a visit' }).first().click()
  const sheet = page.getByRole('dialog', { name: 'One-off service visit' })
  await sheet.waitFor()
  // The reminder text is context for the office person, never copied into the crew note.
  await expect(sheet.getByText('Call about the sprinkler quote')).toBeVisible()
  await expect(sheet.getByLabel('Notes for the crew (optional)')).toHaveValue('')
  await sheet.getByRole('button', { name: 'Add service visit' }).click()
  await expect.poll(() => visits.length).toBe(1)
  expect(visits[0]).toMatchObject({ customer_id: 'cust-1', reminder_id: 'r1', notes: '' })
  await expectNoSidewaysScroll(page)
})

// Stop order for a crew's day: the day itself offers "Reorder · <crew>" (no trip through Filters); then "Best order" and the ▲ ▼
// buttons are tap-sized, moving a stop offers Save order, and Save sends the arranged list. Nothing scrolls sideways.
test('visits board / reorder controls: tap-sized, move a stop, save sends the new order', async ({ page }) => {
  await mockApi(page)
  await asLawnCompany(page)
  const first = HARNESS_VISITS.visits[0]
  const board = { ...HARNESS_VISITS, total: 2, hasMore: false, visits: [first, { ...first, id: 'v6', customerName: 'Pat Lee', address: '5 Old Shell Rd, Medart, FL 32327', routePosition: 5, accessNotes: null }] }
  await page.route(/\/api\/ops\/visits(\?.*)?$/, (route) => route.fulfill(json(board)))
  await page.route(/\/api\/service-plans$/, (route) => route.fulfill(json({ ...HARNESS_SERVICE_PLANS, properties: [] })))
  const saved: Array<Record<string, unknown>> = []
  await page.route('**/api/ops/visits/order', (route) => {
    saved.push(JSON.parse(route.request().postData() || '{}'))
    return route.fulfill(json({ ok: true, beforeMiles: 12.4, afterMiles: 9.8, startKnown: true, withoutLocation: 0, order: ['v6', 'v1'], changedStops: 2 }))
  })
  await page.goto('/dev-harness/visits-board')
  const reorder = page.getByRole('button', { name: 'Reorder · Green Team' }).first()
  await reorder.waitFor()
  expect((await reorder.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  await reorder.click()
  // The crew shows as a filter chip, the way back to every crew.
  await expect(page.getByRole('button', { name: 'Remove filter Green Team' })).toBeVisible()
  const down = page.getByRole('button', { name: 'Move Gulf Coast Property Group down' })
  await down.waitFor()
  const vw = page.viewportSize()!.width
  for (const b of [down, page.getByRole('button', { name: 'Move Pat Lee up' }), page.getByRole('button', { name: /^Best order/ })]) {
    await b.scrollIntoViewIfNeeded()
    const r = (await b.boundingBox())!
    expect(r.height).toBeGreaterThanOrEqual(43.5)
    expect(r.x).toBeGreaterThanOrEqual(0)
    expect(r.x + r.width).toBeLessThanOrEqual(vw)
  }
  await down.click()
  await page.getByRole('button', { name: 'Save order' }).click()
  await expect.poll(() => saved.length).toBe(1)
  expect(saved[0]).toMatchObject({ crew: 'sub-1', action: 'set', order: ['v6', 'v1'] })
  await expectNoSidewaysScroll(page)
})

// DESKTOP width: Call / Text / Email and More (both in the header) are 44px tall at 1200px too, and More holds only Edit
// customer (Log call / Add note / Remind / Send a form are in the one quick-action box; a quote is the next step or the list's button).
test('customer file header / desktop: every action control is 44px tall, More holds Edit customer', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/signing/templates', (route) => route.fulfill(json({ templates: [], saleFlow: true })))
  await page.setViewportSize({ width: 1200, height: 800 })
  await page.goto('/dev-harness/customer-file-lawn-job')
  await page.waitForSelector('text=Testing Tester')
  const header = page.getByTestId('record-header')
  const heights = await page.locator('[data-testid=contact-actions] a[aria-label^="Call"], [data-testid=contact-actions] a[aria-label^="Text"], [data-testid=contact-actions] a[aria-label^="Email"], [data-testid=record-header] button:has-text("More")').evaluateAll((els) => els.map((e) => ({ t: (e.textContent || '').trim(), h: Math.round(e.getBoundingClientRect().height) })))
  expect(heights.length).toBeGreaterThanOrEqual(3)
  for (const x of heights) expect(x.h, `${x.t} is ${x.h}px tall`).toBeGreaterThanOrEqual(44)
  await header.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Edit customer' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Log contact' })).toHaveCount(0)
})

// Lead page: More is the shared sheet on a phone (the old hand-made list ran off the screen).
test('lead header / More stays on the screen', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/lead-header')
  await page.getByRole('button', { name: 'More', exact: true }).click()
  const vp = page.viewportSize()!
  for (const name of ['Create opportunity from lead', 'Delete Lead']) {
    const item = page.getByRole('button', { name })
    await expect(item).toBeVisible()
    const b = (await item.boundingBox())!
    expect(b.x, name).toBeGreaterThanOrEqual(0)
    expect(b.x + b.width, name).toBeLessThanOrEqual(vp.width + 1)
    expect(b.height, name).toBeGreaterThanOrEqual(44)
  }
  await expectNoSidewaysScroll(page)
})

// CF-2: ONE next step. On a phone it is pinned to the bottom (44px, full width, clear of the last row); at 1200px it sits inline
// under the stepper; the label appears once.
test('customer file next step / phone bar and desktop inline', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/customer-file')
  await page.waitForSelector('text=Ashley Gaines')
  const bar = page.getByTestId('page-bottom-bar')
  await expect(bar).toBeVisible()
  await expect(page.getByText('Mark installed')).toHaveCount(1)
  const box = await bar.getByRole('link').boundingBox()
  const vp = page.viewportSize()!
  expect(box!.height).toBeGreaterThanOrEqual(44)
  expect(Math.round(box!.y + box!.height)).toBeLessThanOrEqual(vp.height)
  await expectNoSidewaysScroll(page)
  await page.setViewportSize({ width: 1200, height: 800 })
  const inline = await bar.evaluate((e) => getComputedStyle(e).position)
  expect(inline).toBe('static')
})

// CF single page: a section header toggles through ?open= and remembers the choice per person (best-effort POST).
test('customer file sections / header opens a section and saves the choice', async ({ page }) => {
  await mockApi(page)
  const saved: unknown[] = []
  await page.route('**/api/file-prefs', async (route) => { saved.push(route.request().postDataJSON()); await route.fulfill(json({ ok: true })) })
  await page.goto('/dev-harness/customer-file')
  await page.waitForSelector('text=Needs doing')
  const sales = page.getByRole('button', { name: /^Sales/ })
  await expect(sales).toHaveAttribute('aria-expanded', 'false')
  const box = await sales.boundingBox()
  expect(box!.height).toBeGreaterThanOrEqual(44)
  await sales.click()
  await expect.poll(() => saved.length).toBe(1)
  // The job section is open by default for this deal's stage; the saved choice now holds it plus the one just opened.
  expect((saved[0] as { fileSections: string[] }).fileSections).toEqual(expect.arrayContaining(['sales']))
  await expectNoSidewaysScroll(page)
})

// The notes box under the list is a fixed height with its own scroll: Send stays inside it.
test('customer file notes box / composer stays inside the box at 1200x800', async ({ page }) => {
  await mockApi(page)
  await page.setViewportSize({ width: 1200, height: 800 })
  await page.goto('/dev-harness/customer-file')
  await page.waitForSelector('text=Materials ordered', { state: 'attached' })
  const box = (await page.getByRole('region', { name: 'Notes' }).boundingBox())!
  const send = (await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!
  expect(box.height).toBeLessThanOrEqual(704)
  expect(send.y + send.height).toBeLessThanOrEqual(box.y + box.height)
  await expectNoSidewaysScroll(page)
})

test('customer file stepper / 7 steps, phone line, no Payroll chip', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/customer-file')
  await page.waitForSelector('text=Materials ordered', { state: 'attached' })
  const phone = page.viewportSize()!.width < 640
  if (phone) await expect(page.getByText(/^Step \d of 7: /)).toBeVisible()
  else {
    await expect(page.getByRole('list', { name: 'Progress' }).getByRole('listitem')).toHaveCount(7)
    await expect(page.locator('[aria-current="step"]')).toHaveCount(1)
  }
  await expect(page.getByText('Payroll', { exact: true })).toHaveCount(0)
  await expectNoSidewaysScroll(page)
})

// Deep link to a message on a phone: the thread lives only in the Notes sheet, so the sheet opens on arrival and the message is
// the highlighted one. (Desktop shows the notes under the list instead: no sheet.)
test('customer file message link / phone opens the Notes sheet on the message', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/customer-file/m1')
  const phone = page.viewportSize()!.width < 1024
  if (phone) {
    await expect(page.getByRole('dialog', { name: 'Notes' })).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'Notes' }).locator('#m-m1')).toBeVisible()
    await expectNoSidewaysScroll(page)
  } else {
    await expect(page.getByRole('dialog', { name: 'Notes' })).toHaveCount(0)
  }
})

// PageShell / BottomBar with the app shell ON: on a phone the bar sits ABOVE the Nav tab bar (never under it); at md–lg it starts
// right of the sidebar; neither covers the last row.
test('page shell bottom bar / with Nav: above the phone tab bar, right of the sidebar', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/page-shell-nav')
  await page.waitForSelector('text=Last row')
  const phone = page.viewportSize()!.width < 768
  if (phone) {
    const tab = await page.getByRole('navigation', { name: 'Main' }).boundingBox()
    const bar = await page.getByTestId('page-bottom-bar').boundingBox()
    expect(bar!.y + bar!.height, 'bar is above the tab bar').toBeLessThanOrEqual(tab!.y + 1)
  }
  await page.setViewportSize({ width: 900, height: 800 })
  const bar2 = await page.getByTestId('page-bottom-bar').boundingBox()
  expect(bar2!.x, 'bar starts right of the 15rem sidebar').toBeGreaterThanOrEqual(239)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  const last = await page.getByTestId('last-row').boundingBox()
  const bar3 = await page.getByTestId('page-bottom-bar').boundingBox()
  expect(last!.y + last!.height).toBeLessThanOrEqual(bar3!.y + 1)
})

// CF quick-action box + edit in place + phone Notes sheet.
test('customer file quick actions / 44px buttons, edit phone in place, Notes sheet from the bottom bar', async ({ page }) => {
  await mockApi(page)
  const patched: unknown[] = []
  await page.route('**/api/customers/c1', async (route) => { patched.push(route.request().postDataJSON()); await route.fulfill(json({ customer: {} })) })
  await page.route('**/api/file-events', (route) => route.fulfill(json({ ok: true })))
  await page.goto('/dev-harness/customer-file')
  const box = page.getByTestId('quick-actions')
  await box.waitFor()
  for (const name of ['Log call', 'Add note', 'Send a form']) {
    const el = box.getByRole('button', { name })
    const b = await el.boundingBox()
    expect(b!.height, `${name} height`).toBeGreaterThanOrEqual(44)
  }
  if (page.viewportSize()!.width < 1024) {
    // phone: the bottom bar's Notes opens a full-height sheet with the composer. Checked BEFORE the save below: the save refreshes the
    // page, and a refresh landing while the sheet is open would close it.
    await page.getByTestId('page-bottom-bar').getByRole('button', { name: 'Notes' }).click()
    const notes = page.getByRole('dialog', { name: 'Notes' })
    await expect(notes).toBeVisible()
    const dlg = await notes.boundingBox()
    expect(dlg!.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 2)
    await expect(notes.getByLabel('Message')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(notes).toHaveCount(0)
  }
  // edit phone in place: 16px+ input, Save sends only { phone } to the customer writer
  // (the number and its pencil sit on the header's address row on a computer; a phone edits through More > Edit customer)
  if (page.viewportSize()!.width < 1024) await page.setViewportSize({ width: 1200, height: 900 })
  await page.getByRole('button', { name: 'Edit phone' }).click()
  const input = page.getByLabel('Phone')
  expect(await input.evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16)
  await input.fill('(704) 555-0199')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => patched.length).toBe(1)
  expect(patched[0]).toEqual({ phone: '(704) 555-0199' })
  await expectNoSidewaysScroll(page)
})

// Replying to the customer's portal message: the composer must switch to "To customer" and say so (it used to stay on Team while the
// line read "Replying to Customer"). Written, not run in the build session (browsers not installed).
test('thread composer / reply to a portal message starts as To customer and says so', async ({ page }) => {
  await mockApi(page)
  const portalMsg = { ...HARNESS_THREAD.messages[4], id: 'cp1', user_id: null, author_name: 'Customer', body: 'Help', audience: 'team', via: 'portal', created_at: '2026-10-22T14:00:00Z' }
  const thread = { ...HARNESS_THREAD, messages: [portalMsg, ...HARNESS_THREAD.messages], writable: ['team', 'sales', 'production', 'crew', 'customer'], customerPortal: true, customerEmail: false }
  await page.route((url) => /\/api\/threads\/[^/]+\/messages$/.test(url.pathname), (route) => route.request().method() === 'GET' ? route.fulfill(json(thread)) : route.fulfill(json({ message: portalMsg })))
  await page.goto('/dev-harness/customer-file')
  await expect(page.getByText('From customer portal')).toBeVisible()
  await openPhoneNotes(page)
  await page.getByRole('button', { name: 'Reply to customer' }).first().click()
  await expect(page.getByTestId('replying-to')).toContainText("they'll see this in their portal")
  await expect(page.getByLabel('Audience')).toHaveValue('customer')
  await expect(page.getByTestId('audience-notice')).toContainText('No email goes out')
  await expectNoSidewaysScroll(page)
})

// Daily welcome (owner, 2026-12-18): a centered card that fits the smallest phone; Start my day and Close are 44px+.
test('daily welcome / centered card fits the screen, Start my day is focused and 44px', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/daily-welcome')
  const card = page.getByRole('dialog', { name: 'Good morning, Nathan' })
  await expect(card).toBeVisible()
  await expect(card.getByText('Friday, December 18, 2026')).toBeVisible()
  await expect(card.getByText('Example Exteriors Co')).toBeVisible()
  const box = await card.boundingBox()
  const vp = page.viewportSize()!
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width)
  expect(box!.y).toBeGreaterThan(0)
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height)
  const start = card.getByRole('button', { name: 'Start my day' })
  expect((await start.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect((await card.getByRole('button', { name: 'Close' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await expect(start).toBeFocused()
  await expectNoSidewaysScroll(page)
})

// "+ Task" (owner, 2026-12-23): on the job page's first screen on the smallest phone, and beside Send on a note.
const TASK_FLAGS = { role: 'owner', fullAccess: true, permissions: [], flags: { features: { reminders: true } } }
async function mockTasks(page: Page, posted: Array<Record<string, unknown>>, listed: string[] = []) {
  await page.route('**/api/me/effective-permissions', (route) => route.fulfill(json(TASK_FLAGS)))
  await page.route('**/api/users', (route) => route.fulfill(json({ users: [{ id: 'u1', full_name: 'Nathan Hall' }] })))
  await page.route('**/api/reminders**', async (route) => {
    if (route.request().method() === 'POST') {
      posted.push(JSON.parse(route.request().postData() || '{}'))
      return route.fulfill(json({ reminder: { id: 'r2' } }, 201))
    }
    listed.push(route.request().url())
    return route.fulfill(json({ today: '2026-12-22', seesAll: true, meId: 'u1', reminders: [] }))
  })
}

test('+ Task on the job page: on the first screen, saves for the job, the sheet closes', async ({ page }) => {
  await mockApi(page)
  await mockJob0037(page)
  const posted: Array<Record<string, unknown>> = []
  const listed: string[] = []
  await mockTasks(page, posted, listed)
  await page.goto('/dev-harness/job-page')
  const open = page.getByRole('button', { name: '+ Task' })
  await open.waitFor()
  await expect(open).toHaveCount(1)
  // One button mounted (not a hidden second one for desktop): one instance reads the job's tasks. `next dev` (strict mode) runs
  // its effect twice; two instances would read four times.
  await page.waitForLoadState('networkidle')
  expect(listed.length).toBeLessThanOrEqual(2)
  await expect(open).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: `test-results/task-job-${test.info().project.name}.png` })
  await open.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('What needs doing?').fill('Order drip edge')
  await dialog.getByRole('button', { name: 'Tomorrow' }).click()
  await page.screenshot({ path: `test-results/task-sheet-${test.info().project.name}.png` })
  await dialog.getByRole('button', { name: 'Save task' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Task saved for tomorrow')).toBeVisible()
  await page.screenshot({ path: `test-results/task-saved-${test.info().project.name}.png` })
  expect(posted).toHaveLength(1)
  expect(posted[0]).toMatchObject({ body: 'Order drip edge', dueOn: '2026-12-23' })
  expect(posted[0].jobId).toBeTruthy()
  await expectNoSidewaysScroll(page)
})

test('+ Task beside Send on a note: full-size, fits, opens the same sheet with the note text', async ({ page }) => {
  await mockApi(page)
  const posted: Array<Record<string, unknown>> = []
  await mockTasks(page, posted)
  await page.goto('/dev-harness/customer-file')
  await openPhoneNotes(page)
  const composer = page.getByRole('textbox', { name: 'Message' })
  await composer.fill('Order the drip edge')
  const add = composer.locator('xpath=..').getByRole('button', { name: '+ Task' })
  await add.scrollIntoViewIfNeeded()
  const box = (await add.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(43.5)
  await page.screenshot({ path: `test-results/task-composer-${test.info().project.name}.png` })
  await add.click()
  await expect(page.getByRole('dialog').getByLabel('What needs doing?')).toHaveValue('Order the drip edge')
  await page.screenshot({ path: `test-results/task-from-note-${test.info().project.name}.png` })
  await expectNoSidewaysScroll(page)
})

for (const width of [1280, 1440])
  for (const count of [5, 8])
    test(`dispatch day at ${width}px shows all ${count} crews beside Not assigned`, async ({ page }) => {
      await mockApi(page)
      const subs = Array.from({ length: count }, (_, i) => ({ id: `s${i}`, company_name: `Carolina Siding Crew ${i + 1}` }))
      await page.route('**/api/ops/install-schedule?*', (route) => route.fulfill(json({ subs, scheduled: [], unscheduled: [{ id: 'q', job_id: 'j-q', job_number: '26-0022', trade: 'siding', customer_name: 'Pat Lee', address_text: null, job_status: 'sold' }], orgTrades: [] })))
      await page.route('**/api/ops/visits?*', (route) => route.fulfill(json({ visits: [] })))
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/dev-harness/dispatch')
      const columns = page.locator('section[data-column]')
      // An empty "No crew yet" takes no column.
      await expect(columns).toHaveCount(count)
      await openFoldedTray(page)
      const tray = (await page.getByPlaceholder('Search jobs').boundingBox())!
      for (const box of await columns.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as { left: number; right: number; width: number }))) {
        expect(box.left).toBeGreaterThanOrEqual(0)
        expect(box.right).toBeLessThan(tray.x)
        expect(box.width).toBeGreaterThanOrEqual(160)
      }
    })

/** Long, real-world names on every schedule card (2026-12-23: a lot job's trade line and pill spilled into the next day). */
async function longNames(page: Page) {
  const today = new Date().toLocaleDateString('en-CA')
  const lot = 'Legacy Oaks at Harrisburg Commons · Lot 117B'
  const crew = 'Bartholomew-Featherstonehaugh Exteriors & Restoration'
  const row = (id: string, sub: string | null, extra: Record<string, unknown> = {}) => ({ id, job_id: `j-${id}`, job_number: '26-000000112', trade: 'tractor', customer_name: 'Wolfeschlegelsteinhausenbergerdorff Family Trust', address_text: '41250 Northwest Concord-Mooresville Connector Road', lot_label: lot, scheduled_date: today, scheduled_time_start: null, install_days: 1, assigned_sub_id: sub, status: 'scheduled', ...extra })
  await page.route('**/api/ops/install-schedule?*', (route) => route.fulfill(json({
    subs: [{ id: 's1', company_name: crew, services: ['Supercalifragilisticexcavationservices'], can_email: false, scheduling_email: null }],
    scheduled: [row('a', null), row('b', 's1', { lot_label: null })],
    unscheduled: [row('q', null, { job_status: 'materials_ordered_waiting', sold_at: '2026-01-02' })],
    orgTrades: [{ slug: 'tractor', label: 'Tractor / land work and finish grading' }],
    holidays: { [today]: 'Founders Appreciation Day (companywide shutdown)' },
  })))
  await page.route('**/api/ops/visits?*', (route) => route.fulfill(json({ visits: [] })))
}
/** Everything inside a card (and each crew / day heading) stays within its own box, left and right, and no status word is cut. */
const spills = (page: Page, boxes: string) =>
  page.locator(boxes).evaluateAll((els) =>
    els.flatMap((box) => {
      const b = box.getBoundingClientRect()
      if (!b.width) return []
      return [box, ...Array.from(box.querySelectorAll('*'))].flatMap((el) => {
        const e = el as HTMLElement
        const r = e.getBoundingClientRect()
        if (r.width <= 1) return []
        const out = r.right > b.right + 1 || r.left < b.left - 1
        // A one-line fact cut with an ellipsis (the Month's bars) stays inside its card; the full words are in the card's title.
        const wide = e.clientWidth > 1 && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' && getComputedStyle(e).textOverflow !== 'ellipsis' && !['INPUT', 'SELECT'].includes(e.tagName)
        // A status word on two lines is cut in half ("Schedule / d"). Long names may break anywhere.
        const split = Array.from(e.matches('[data-status-word], [data-status-word] *') ? e.childNodes : []).flatMap((n) => {
          if (n.nodeType !== Node.TEXT_NODE) return []
          return Array.from((n.textContent ?? '').matchAll(/[^\s\-/·]+/g)).flatMap((w) => {
            const range = document.createRange()
            range.setStart(n, w.index!)
            range.setEnd(n, w.index! + w[0].length)
            const tops = new Set(Array.from(range.getClientRects()).filter((c) => c.width > 0).map((c) => Math.round(c.top)))
            return tops.size > 1 ? [`${e.tagName} "${w[0]}" split across lines`] : []
          })
        })
        return [...split, ...(out || wide ? [`${e.tagName} "${(e.textContent ?? '').slice(0, 50)}" ${out ? 'past its card' : 'wider than itself'}`] : [])]
      })
    })
  )

for (const [screen, width] of [['ops-schedule', 1024], ['ops-schedule', 1280], ['ops-schedule', 0], ['schedule-month', 1024], ['schedule-month', 0], ['dispatch-today', 1024], ['dispatch-today', 0]] as const)
  test(`long names stay inside their cards: ${screen} ${width || 'phone'}`, async ({ page }) => {
    await mockApi(page)
    await longNames(page)
    if (width) await page.setViewportSize({ width, height: 900 })
    await page.goto(`/dev-harness/${screen}`)
    const tray = page.getByRole('button', { name: /^Not assigned/ })
    // Month on a phone lists a day's cards after it is tapped.
    if (!width && screen === 'schedule-month') await page.locator(`button[data-day="${new Date().toLocaleDateString('en-CA')}"]`).click()
    await page.locator('[data-card]:visible').first().waitFor()
    expect(await spills(page, '[data-card]:visible, [data-crew-label]:visible, [data-day-head]:visible')).toEqual([])
    if (!width) {
      await tray.click()
      await page.getByRole('dialog').locator('[data-card]').first().waitFor()
      expect(await spills(page, '[role=dialog] [data-card], [role=dialog] aside li')).toEqual([])
    } else {
      await openFoldedTray(page)
      expect(await spills(page, 'aside[aria-label="Not assigned"] li')).toEqual([])
    }
  })

// ----- "My pay" on the dashboard (components/CommissionWidget.tsx + the Estimated pay card) -----
const MY_PAY_NOW = {
  current: { periodId: 'w2', amount: 3300, state: 'estimate', weekStart: '2026-12-14', weekEnd: '2026-12-20', payDate: '2026-12-25', paydayPassed: false },
  coming: { amount: 2310, jobs: 2 },
  last: { periodId: 'w1', amount: 1155, payDate: '2026-12-18' },
}
const MY_COMP_PLAN = { hasCompPlan: true, compPlan: { id: 'p', name: 'Closer', plan_type: 'percentage', base_percentage: 7, volume_bonuses: [] }, assignment: { override_percentage: null } }
test('my pay card: once per screen; an estimate, approved pay and a passed payday never read alike', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/user/comp-plan*', (route) => route.fulfill(json(MY_COMP_PLAN)))
  const show = (pay: Record<string, unknown>) => page.route('**/api/commissions/weekly', (route) => route.fulfill(json({ pay })))
  await page.goto('/dev-harness/dashboard')
  const card = page.getByTestId('my-pay-card')
  const now = page.getByTestId('my-pay-now')
  await expect(now).toHaveCount(1)
  await expect(now).toContainText('About $3,300')
  await expect(now).toContainText('Not approved yet')
  await expect(now).toContainText('Expected Fri, Dec 25')
  await expect(now).toContainText('For work Dec 14 to 20')
  await expect(card.getByText('about $2,310')).toBeVisible()
  await expect(card.getByRole('link', { name: /Last check/ })).toHaveAttribute('href', '/commissions/statement/w1')
  for (const el of [...(await card.getByRole('button').all()), ...(await card.getByRole('link').all())]) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  await expectNoSidewaysScroll(page)

  await show({ ...MY_PAY_NOW, current: { ...MY_PAY_NOW.current, paydayPassed: true } })
  await page.reload()
  await expect(now).toContainText('Payday was Fri, Dec 25. Waiting for approval.')
  await show({ ...MY_PAY_NOW, current: { ...MY_PAY_NOW.current, state: 'approved' }, coming: null })
  await page.reload()
  await expect(now).toContainText('$3,300.00')
  await expect(now).toContainText('Approved')
  await expect(now).toContainText('Payday Fri, Dec 25')
  await expect(now).not.toContainText('About')
  await expect(card.getByText('Still to come')).toHaveCount(0)
})
test('my pay card: My Comp Plan opens with the rate; an admin with no plan is never told to ask for one', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/user/comp-plan*', (route) => route.fulfill(json(MY_COMP_PLAN)))
  await page.goto('/dev-harness/dashboard')
  const card = page.getByTestId('my-pay-card')
  const dialog = page.getByRole('dialog', { name: 'My Comp Plan' })
  await expect(async () => {
    if (!(await dialog.isVisible())) await card.getByRole('button', { name: 'My Comp Plan' }).click({ timeout: 2000 })
    await expect(dialog).toBeVisible({ timeout: 2000 })
  }).toPass()
  await expect(dialog.getByText('7%')).toBeVisible()
  await page.route('**/api/user/comp-plan*', (route) => route.fulfill(json({ hasCompPlan: false, compPlan: null })))
  await page.reload()
  await expect(card).toBeVisible() // there is pay to show
  await expect(card.getByRole('button', { name: 'My Comp Plan' })).toHaveCount(0)
  await expect(page.getByText(/ask (a|your) manager/i)).toHaveCount(0)
  // …and with no pay either, no card at all.
  await page.route('**/api/commissions/weekly', (route) => route.fulfill(json({ pay: { ...MY_PAY_NOW, current: { ...MY_PAY_NOW.current, amount: 0 }, coming: null, last: null } })))
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(card).toHaveCount(0)
})
test('my pay card: a failed load says so and offers Try again, never $0', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/user/comp-plan*', (route) => route.fulfill(json(MY_COMP_PLAN)))
  let ok = false
  await page.route('**/api/commissions/weekly', (route) => route.fulfill(ok ? json({ pay: MY_PAY_NOW }) : { status: 500, contentType: 'application/json', body: '{}' }))
  await page.goto('/dev-harness/dashboard')
  const card = page.getByTestId('my-pay-card')
  await expect(card.getByText('Could not load your pay.')).toBeVisible()
  expect(await card.innerText()).not.toContain('$')
  ok = true
  await card.getByRole('button', { name: 'Try again' }).click()
  await expect(card.getByText('About $3,300')).toBeVisible()
})

// ----- "What could I make?" (components/PayCalculator.tsx), opened from the dashboard's Estimated pay card -----
const PAY_CALC = { plan: { id: 'p', plan_type: 'percentage', base_percentage: 7 }, overridePercentage: null, hourlyRate: null, overtimeAfterHours: 40, selfGenRatePercent: 6, side: 'closer', recent: { jobs: 12, perMonth: 4, avgPrice: 16500 } }
async function openPayCalculator(page: Page, calculator: Record<string, unknown>) {
  await mockApi(page)
  await page.route('**/api/user/comp-plan*', (route) => route.fulfill(json(new URL(route.request().url()).searchParams.has('calculator') ? { calculator } : MY_COMP_PLAN)))
  await page.goto('/dev-harness/dashboard')
  const dialog = page.getByRole('dialog', { name: 'What could I make?' })
  await expect(async () => {
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'What could I make?' }).first().click({ timeout: 2000 })
    await expect(dialog).toBeVisible({ timeout: 2000 })
  }).toPass()
  return dialog
}

test('pay calculator: the answer and the questions fit without scrolling, both ways round', async ({ page }) => {
  const dialog = await openPayCalculator(page, PAY_CALC)
  const answer = dialog.getByTestId('pay-answer')
  await expect(answer).toContainText('$4,620')
  await expect(answer).toContainText('4 jobs × $1,155')
  const screen = page.viewportSize()!.height
  for (const el of [answer, dialog.getByRole('textbox', { name: 'Jobs a month' }), dialog.getByRole('textbox', { name: 'Average job price' }), dialog.getByRole('textbox', { name: 'Jobs you found' })]) {
    const b = (await el.boundingBox())!
    expect(b.y).toBeGreaterThanOrEqual(0)
    expect(b.y + b.height).toBeLessThanOrEqual(screen)
  }
  for (const b of await dialog.getByRole('button').all()) {
    const box = (await b.boundingBox())!
    expect(Math.min(box.width, box.height), (await b.getAttribute('aria-label')) ?? (await b.innerText())).toBeGreaterThanOrEqual(43.5)
  }
  await dialog.getByRole('button', { name: 'More: Jobs you found' }).click()
  await expect(answer).toContainText('$5,610')
  await expect(answer).toContainText('3 jobs × $1,155 + 1 you found × $2,145')
  // Turned round at the same numbers it says the same number of jobs.
  await dialog.getByRole('button', { name: 'Start from a goal' }).click()
  await expect(answer).toContainText('4 jobs a month')
  await dialog.getByRole('textbox', { name: 'I want to make' }).fill('9000')
  await expect(answer).toContainText('7 jobs a month')
  await dialog.getByRole('button', { name: 'Count my jobs' }).click()
  await expect(dialog.getByRole('textbox', { name: 'Jobs a month' })).toHaveValue('7')
  await expectNoSidewaysScroll(page)
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()
})

test('pay calculator: the answer stays in view above the phone keyboard', async ({ page }) => {
  const dialog = await openPayCalculator(page, PAY_CALC)
  const price = dialog.getByRole('textbox', { name: 'Average job price' })
  await price.click()
  // A phone keyboard shrinks only the visual viewport.
  const free = page.viewportSize()!.height - 260
  await page.evaluate((h) => {
    Object.defineProperty(window.visualViewport, 'height', { get: () => h, configurable: true })
    window.visualViewport!.dispatchEvent(new Event('resize'))
  }, free)
  await price.fill('20000')
  const answer = dialog.getByTestId('pay-answer')
  await expect(answer).toContainText('$5,600')
  for (const el of [answer, price]) {
    await expect.poll(async () => { const b = (await el.boundingBox())!; return b.y >= 0 && b.y + b.height <= free }).toBe(true)
  }
})

test('pay calculator: only what the plan uses, and no number without a plan', async ({ page }) => {
  let dialog = await openPayCalculator(page, { ...PAY_CALC, selfGenRatePercent: 0, recent: null })
  await expect(dialog.getByTestId('pay-answer')).toContainText('$700')
  await expect(dialog.getByText('Jobs you found')).toHaveCount(0)
  await expect(dialog.getByText('Sits a month')).toHaveCount(0)
  dialog = await openPayCalculator(page, { ...PAY_CALC, plan: { id: 'p', plan_type: 'hourly' }, hourlyRate: 22.5, selfGenRatePercent: 0, recent: null })
  await expect(dialog.getByTestId('pay-answer')).toContainText('$900 a week')
  await expect(dialog.getByTestId('pay-answer')).toContainText('40 hours × $22.50')
  dialog = await openPayCalculator(page, { ...PAY_CALC, plan: null, recent: null })
  await expect(dialog.getByText('You don’t have a pay plan yet')).toBeVisible()
  expect(await dialog.innerText()).not.toMatch(/\$|\d/)
})

// A pop-up's scroll lock sets the body's left padding to 0 (and a right margin for the scrollbar it hides). The sidebar's room must win
// on a computer, stay away without the menu and on a phone, and the side panel's own room is untouched.
test('app shell / pop-up: the page does not slide under the sidebar while a pop-up is open', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/ops-schedule?today=' + SCHEDULE_TEST_DAY)
  const padding = (shell: boolean, panel = false) =>
    page.evaluate(([shell, panel]) => {
      document.body.classList.toggle('has-app-shell', shell)
      document.documentElement.toggleAttribute('data-side-panel', panel)
      // What react-remove-scroll adds, after our styles, where the scrollbar has a width of 15px.
      document.body.setAttribute('data-scroll-locked', '1')
      const lock = document.createElement('style')
      lock.textContent = 'body[data-scroll-locked] { overflow: hidden !important; padding-left: 0px; padding-top: 0px; padding-right: 0px; margin-right: 15px !important; }'
      document.body.appendChild(lock)
      const s = getComputedStyle(document.body)
      const out = [s.paddingLeft, s.paddingRight]
      lock.remove()
      return out
    }, [shell, panel] as const)
  await page.setViewportSize({ width: 1440, height: 900 })
  expect(await padding(true)).toEqual(['240px', '0px'])
  expect(await padding(false)).toEqual(['0px', '0px'])
  expect(await padding(true, true)).toEqual(['240px', '520px'])
  await page.setViewportSize({ width: 375, height: 667 })
  expect((await padding(true))[0]).toBe('0px')
})

// ----- The number tiles on a phone are one short row, so the list under them starts high up (2026-12-27) -----
for (const screen of ['phone-fleet'])
  test(`phone: ${screen} keeps its numbers in one row`, async ({ page }) => {
    await mockApi(page)
    await page.goto(`/dev-harness/${screen}`)
    const tiles = page.locator('.look-stat >> visible=true')
    await tiles.first().waitFor()
    const tops = await tiles.evaluateAll((els) => Array.from(new Set(els.map((e) => Math.round(e.getBoundingClientRect().top)))))
    expect(tops.length, `number boxes are stacked: ${tops.join(', ')}`).toBe(1)
  })

/** Label of the first tile, top row first then left: on a phone the warning one leads. */
const firstTile = (page: Page) => page.locator('.look-stat >> visible=true').evaluateAll((els) => els.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0].querySelector('p')?.textContent)

// Number boxes are read as a block, so they are a full grid with nothing cut at the edge (2026-12-29).
for (const screen of ['pay-week', 'bonuses', 'all-invoices', 'time-week', 'work-orders', 'signing-list'])
  test(`phone: ${screen} shows every number box on screen, two across`, async ({ page }) => {
    await mockApi(page)
    await page.goto(`/dev-harness/${screen}`)
    const tiles = page.locator('.look-stat >> visible=true')
    await tiles.first().waitFor()
    const boxes = await tiles.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), left: r.left, right: r.right })))
    // Two to a row; an odd count ends with one box across the whole row.
    const rows = Array.from(new Set(boxes.map((b) => b.top))).map((top) => boxes.filter((b) => b.top === top))
    expect(rows.map((r) => r.length)).toEqual(boxes.map((_, i) => i).filter((i) => i % 2 === 0).map((i) => Math.min(2, boxes.length - i)))
    if (boxes.length % 2) expect(rows[rows.length - 1][0].right - rows[rows.length - 1][0].left).toBeGreaterThan(rows[0][0].right - rows[0][0].left + rows[0][1].right - rows[0][1].left)
    for (const b of boxes) { expect(b.left).toBeGreaterThanOrEqual(0); expect(b.right).toBeLessThanOrEqual(page.viewportSize()!.width) }
  })

test('phone: a seven-figure total stays inside its small tile, and Needs you leads', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/admin/payroll/pay-week', (r) => r.fulfill(json({ ...PAY_WEEK, totals: { ...PAY_WEEK.totals, amount: 1230684 } })))
  await page.goto('/dev-harness/pay-week')
  const amount = page.locator('.look-stat p', { hasText: '$1,230,684.00' })
  await amount.waitFor()
  expect(await amount.evaluate((p) => { const r = document.createRange(); r.selectNodeContents(p); const tile = p.closest('.look-stat')!.getBoundingClientRect(); return Math.ceil(r.getBoundingClientRect().right - (tile.right - 8)) })).toBeLessThanOrEqual(0)
  expect(await firstTile(page)).toBe('Needs you')
})

test('phone: Declined or expired leads the forms tiles', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/signing-list')
  await page.locator('.look-stat >> visible=true').first().waitFor()
  expect(await firstTile(page)).toBe('Declined or expired')
})

test('phone: a new pay period is made at the top, with its error and success beside the form', async ({ page }) => {
  await mockApi(page)
  await phoneApi(page)
  let fail = true
  await page.route('**/api/admin/payroll/periods', (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    return route.fulfill(fail ? json({ error: 'Those dates overlap another period.' }, 400) : json({ ok: true }))
  })
  await page.goto('/dev-harness/phone-payroll-periods')
  const period = page.locator('li >> visible=true').filter({ hasText: 'Week of October' }).first()
  await period.waitFor()
  const open = page.getByRole('button', { name: 'New period' })
  await expect(open).toBeInViewport()
  expect((await open.boundingBox())!.y).toBeLessThan((await period.boundingBox())!.y)
  await expect(page.getByRole('button', { name: 'Create period' })).toBeHidden()
  await open.click()
  await page.getByLabel('Label').fill('2026-W44')
  await page.getByLabel('Cutoff (local → UTC)').fill('2026-11-01T23:59')
  await page.getByLabel('Pay date').fill('2026-11-06')
  await page.getByRole('button', { name: 'Create period' }).click()
  const error = page.getByRole('alert').filter({ hasText: 'overlap' }).locator('visible=true')
  await expect(error).toHaveCount(1)
  await expect(error).toBeInViewport()
  fail = false
  await page.getByRole('button', { name: 'Create period' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Pay period created.' })).toBeInViewport()
})

// A name beside the "Inactive" chip once had no width of its own and broke mid-word.
test('phone: appointment type names never split a word at 375px', async ({ page }) => {
  await mockApi(page)
  await phoneApi(page)
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/dev-harness/phone-scheduling')
  await page.getByRole('heading', { name: 'Round-robin queues' }).waitFor()
  const split = await page.locator('p.font-medium').evaluateAll((els) => els.flatMap((el) => {
    const text = el.firstChild
    if (!text || text.nodeType !== 3) return []
    return Array.from((text.textContent || '').matchAll(/[^\s-]+-?/g)).filter((m) => {
      const range = document.createRange()
      range.setStart(text, m.index!)
      range.setEnd(text, m.index! + m[0].length)
      return range.getClientRects().length > 1
    }).map((m) => m[0])
  }))
  expect(split).toEqual([])
})

test('phone: a seven-figure price does not push the pricing page sideways at 320px', async ({ page }) => {
  await mockApi(page)
  await phoneApi(page)
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/dev-harness/phone-pricing')
  await page.getByRole('heading', { name: 'Service Types & Prices' }).waitFor()
  await page.getByRole('button', { name: 'Set Default' }).first().waitFor()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

// Admin → Sisu → Heats / Prizes to hand out / Badges (app/admin/sisu/incentives).
async function mockSisuAdmin(page: Page) {
  await mockApi(page)
  await page.route('**/api/admin/incentives**', (route) => route.fulfill(json(route.request().url().includes('resource=prizes') ? HARNESS_HAND_OUT : HARNESS_ADMIN_INCENTIVES)))
}
/** Every button on the screen itself (not the app menu) that is too small to tap. */
const smallSisuTaps = (page: Page) => page.locator('nav[aria-label="Sisu program sections"] a, nav[aria-label="Sisu program sections"] ~ div button:visible, [role="dialog"] button:visible').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.getAttribute('title') || e.textContent))
/** The page never slides sideways on the phone itself, at 320, or on a tablet beside the sidebar. */
async function sisuFitsEveryWidth(page: Page) {
  const own = page.viewportSize()!
  for (const width of [own.width, 320, 768, 820, 1024]) {
    await page.setViewportSize({ width, height: own.height })
    await expectNoSidewaysScroll(page)
  }
  await page.setViewportSize(own)
}

test('sisu admin / heats: the list fits every width and the filters stay inside their box', async ({ page }) => {
  await mockSisuAdmin(page)
  await page.goto('/dev-harness/admin-incentives?look=pearl')
  await expect(page.getByText('Hat for 300 doors')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Heats (4)' })).toBeVisible()
  expect(await smallSisuTaps(page)).toEqual([])
  await sisuFitsEveryWidth(page)
  await page.setViewportSize({ width: 320, height: 640 })
  const filters = page.getByRole('group', { name: 'Show heats' })
  const box = (await filters.boundingBox())!
  const last = (await filters.getByRole('button', { name: 'Completed' }).boundingBox())!
  expect(last.x + last.width).toBeLessThanOrEqual(box.x + box.width - 3)
  expect(await filters.getByRole('button', { name: 'Completed' }).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
})

test('sisu admin / heats on an iPad: Edit and Cancel are on screen, not off to the right', async ({ page }) => {
  await mockSisuAdmin(page)
  for (const width of [768, 820, 1024]) {
    await page.setViewportSize({ width, height: 1024 })
    await page.goto('/dev-harness/admin-incentives?look=pearl')
    await expect(page.getByText('Hat for 300 doors')).toBeVisible()
    for (const name of ['Edit', 'Cancel']) {
      const box = (await page.getByRole('button', { name, exact: true }).first().boundingBox())!
      expect(box.x + box.width, `${name} at ${width}`).toBeLessThanOrEqual(width)
    }
  }
})

test('sisu admin / badges: the cards and the edit sheet fit', async ({ page }) => {
  await mockSisuAdmin(page)
  await page.goto('/dev-harness/admin-incentives?tab=badges&look=pearl')
  await expect(page.getByText('Door machine')).toBeVisible()
  await sisuFitsEveryWidth(page)
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
  await expect(page.getByRole('button', { name: 'Drop the picture here, or tap to upload' })).toBeVisible()
  expect(await smallSisuTaps(page)).toEqual([])
  await expectNoSidewaysScroll(page)
})

test('sisu admin / prizes to hand out: fits every width, one tap hands out and Undo takes it back', async ({ page }) => {
  await mockSisuAdmin(page)
  await page.goto('/dev-harness/admin-incentives?tab=prizes&look=pearl')
  await expect(page.getByText('Jordan Vale · Gift card · $100')).toBeVisible()
  await expect(page.getByText('Won Dec 28, 2026')).toBeVisible()
  expect(await smallSisuTaps(page)).toEqual([])
  await sisuFitsEveryWidth(page)
  await page.getByRole('button', { name: /^Mark handed out: Jordan Vale/ }).click()
  await expect(page.getByText(/Handed out just now/)).toBeVisible()
  await page.waitForTimeout(1100) // a row ignores taps for a second after it changes
  await page.getByRole('button', { name: /^Undo handed out: Jordan Vale/ }).click()
  await expect(page.getByRole('button', { name: /^Mark handed out: Jordan Vale/ })).toBeVisible()
})

test('sisu admin / dark: the step bar and the badge switch can be seen', async ({ page }) => {
  await mockSisuAdmin(page)
  /** How far apart two fills are (WCAG contrast): the thing and what it sits on. */
  const apart = (thing: Locator, under: Locator) => Promise.all([thing, under].map((l) => l.evaluate((e) => getComputedStyle(e).backgroundColor))).then(([a, b]) => {
    const light = (c: string) => c.match(/[\d.]+/g)!.slice(0, 3).map(Number).reduce((sum, v, i) => sum + [0.2126, 0.7152, 0.0722][i] * (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4), 0)
    const [x, y] = [light(a), light(b)].sort((m, n) => n - m)
    return (x + 0.05) / (y + 0.05)
  })
  await page.goto('/dev-harness/admin-incentives?tab=badges&look=pearl')
  await expect(page.getByText('Door machine')).toBeVisible()
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  for (const title of ['Deactivate', 'Activate']) {
    const track = page.getByTitle(title, { exact: true }).first().locator(':scope > span')
    await expect.poll(() => apart(track.locator('span'), track), { message: title }).toBeGreaterThanOrEqual(3) // the track fades to its dark color
  }
  await page.goto('/dev-harness/admin-incentives?look=pearl')
  await page.getByRole('button', { name: '+ New Heat' }).click()
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  const d = page.getByRole('dialog')
  const steps = d.locator('[aria-hidden="true"] > div')
  expect(await apart(steps.first(), d)).toBeGreaterThanOrEqual(3)
  expect(await apart(steps.first(), steps.last())).toBeGreaterThanOrEqual(3)
})

// My Sisu: every badge opens one box saying what it takes (app/sisu/IncentivesClient.tsx BadgeBox).
test('sisu badges / tap one: what it takes fits the phone, and the box closes back to the badge', async ({ page }) => {
  await mockApi(page)
  await page.goto('/dev-harness/sisu-badges?look=pearl')
  const badge = page.getByRole('button', { name: 'About the Door machine badge' })
  await badge.click()
  const box = page.getByRole('dialog')
  await expect(box).toContainText('Knock 300 doors in one week')
  await expect(box).toContainText('88 more doors to go')
  expect((await box.getByRole('button', { name: 'Close' }).boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  const own = page.viewportSize()!
  await page.setViewportSize({ width: 320, height: own.height })
  await expectNoSidewaysScroll(page)
  expect(await box.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  await expect(badge).toBeFocused()
  await page.getByRole('button', { name: 'About the Front porch favorite badge' }).click()
  await expect(box).toContainText('Note: Three neighbors called about you.')
})


// "Paid as" (W-2, 1099, owner): Pay this week, the year by person and My pay (components/payroll/PaidAsEditor.tsx, PayYearClient.tsx).
async function paidAsApi(page: Page) {
  await mockApi(page)
  const sent: Array<{ method: string; body: Record<string, unknown> }> = []
  await page.route('**/api/admin/payroll/pay-week', (r) => r.fulfill(json({ ...PAY_WEEK, paidAs: WEEK_PAID_AS })))
  await page.route('**/api/admin/payroll/pay-year**', (r) => r.fulfill(json(r.request().url().includes('part=weeks') ? PAY_YEAR_WEEKS : PAY_YEAR)))
  await page.route('**/api/admin/payroll/paid-as**', (r) => {
    const m = r.request().method()
    if (m === 'GET') return r.fulfill(json(PERSON_PAID_AS))
    sent.push({ method: m, body: r.request().postDataJSON() })
    return r.fulfill(json({ ok: true, changed: 1 }))
  })
  return sent
}

test('paid as / pay week: totals filter the list, and nobody is ticked for you', async ({ page }) => {
  const sent = await paidAsApi(page)
  await page.goto('/dev-harness/pay-week')
  const totals = page.getByRole('group', { name: 'Show by how people are paid' })
  await expect(totals).toContainText('$3,404.50')
  await expectNoSidewaysScroll(page)
  await totals.getByRole('button', { name: /^W-2/ }).click()
  await expect(page.getByRole('button', { name: /Casey Park/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Jordan Vale/ })).toHaveCount(0)
  await totals.getByRole('button', { name: /^W-2/ }).click()
  await page.getByRole('button', { name: 'Set them' }).click()
  const box = page.getByRole('dialog')
  await expect(box.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  expect(await box.getByRole('checkbox', { checked: true }).count()).toBe(0)
  await box.getByRole('button', { name: 'Set all sales reps to 1099' }).click()
  await box.getByRole('button', { name: 'Set 1 person to 1099' }).click()
  await expect(box).toHaveCount(0)
  expect(sent).toEqual([{ method: 'POST', body: { userIds: ['u-taylor'], paidAs: '1099', startsOn: null, onlyNotSet: true } }])
})

test('paid as / one person: a change has a start day, and hourly with 1099 gets one line', async ({ page }) => {
  const sent = await paidAsApi(page)
  await page.goto('/dev-harness/pay-week')
  await page.getByRole('button', { name: /Mia Cruz/ }).click()
  await expect(page.getByText('Hourly pay usually means W-2. Check with your accountant.')).toBeVisible()
  await page.getByText('Paid as: Contractor (1099)').locator('..').getByRole('button', { name: 'Change' }).click()
  const box = page.getByRole('dialog')
  await box.getByRole('radio', { name: 'Employee (W-2)' }).click()
  await expect(box.getByLabel('Date')).toHaveValue('2026-10-25')
  await expectNoSidewaysScroll(page)
  expect(await box.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
  for (const b of await box.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  await box.getByRole('button', { name: 'Save W-2' }).click()
  await expect.poll(() => sent).toEqual([{ method: 'POST', body: { userIds: ['u-mia'], paidAs: 'w2', startsOn: '2026-10-25' } }])
})

test('paid as / before the database update: Pay this week looks as it always did', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/admin/payroll/pay-week', (r) => r.fulfill(json({ ...PAY_WEEK, paidAs: { ready: false, types: {}, totals: [], ask: [] } })))
  await page.goto('/dev-harness/pay-week')
  await page.getByRole('button', { name: /Jordan Vale/ }).click()
  await expect(page.getByText(/Paid as|W-2|1099/)).toHaveCount(0)
})

test('paid as / the year: contractors first, seven figures fit, gifts stand apart', async ({ page }) => {
  await paidAsApi(page)
  await page.goto('/dev-harness/pay-year')
  await expect(page.getByText('$2,000 or more: send a 1099')).toBeVisible()
  await expect(page.getByText('$2,000 or more if gifts count')).toBeVisible()
  await expect(page.getByText('$410.00 in 2 payments isn’t split by person yet.')).toBeVisible()
  await expect(page.getByText('Casey Park')).toHaveCount(0)
  await expectNoSidewaysScroll(page)
  await page.setViewportSize({ width: 320, height: page.viewportSize()!.height })
  await expectNoSidewaysScroll(page)
  await page.getByRole('button', { name: /^Not set/ }).click()
  await expect(page.getByText('Tap the name to set W-2 or 1099.')).toBeVisible()
})

test('paid as / the year: the totals show first, the weeks past payday fill in after, and a failed check says so', async ({ page }) => {
  await paidAsApi(page)
  let asks = 0
  let answer: () => void = () => undefined
  const held = new Promise<void>((go) => { answer = go })
  await page.route('**/api/admin/payroll/pay-year?*part=weeks*', async (r) => {
    if (++asks > 1) return r.fulfill(json(PAY_YEAR_WEEKS))
    await held
    return r.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
  })
  await page.goto('/dev-harness/pay-year')
  await expect(page.getByText('$2,000 or more: send a 1099')).toBeVisible()
  await expect(page.getByText('Checking unapproved weeks…')).toBeVisible()
  const card = page.getByRole('region', { name: 'Never approved' })
  await expect(card).toHaveCount(0)
  answer()
  await expect(card.getByText('Could not work out if anything is owed')).toHaveCount(2)
  await expect(page.getByText('Checking unapproved weeks…')).toHaveCount(0)
  await page.getByRole('button', { name: 'Check the weeks again' }).click()
  await expect(card.getByText('Could not work out if anything is owed')).toHaveCount(1)
  await expectNoSidewaysScroll(page)
})

test('paid as / My pay: a contractor reads how they are paid', async ({ page }) => {
  await mockApi(page)
  await page.route('**/api/me/pay', (r) => r.fulfill(json({ ...MY_PAY, paidAs: '1099' })))
  await page.goto('/dev-harness/my-pay')
  await expect(page.getByText('For this check you are paid as: Contractor (1099). No taxes were taken out. You are responsible for your own taxes.')).toBeVisible()
  await expectNoSidewaysScroll(page)
})

test('paid as / Users: one Save for the whole window, and the W-9 tick never drops a choice', async ({ page }) => {
  const sent = await paidAsApi(page)
  await page.route('**/api/admin/users', (r) => {
    if (r.request().method() === 'PUT') sent.push({ method: 'PUT users', body: {} })
    return r.fulfill(json(r.request().method() === 'GET' ? { users: [{ id: 'u1', full_name: 'Jordan Vale', email: 'jordan@example.com', role: 'sales_rep', active: true, custom_role: null, manager: null, team: null, region: null, dashboard_view: 'sales' }], teams: [], regions: [], customRoles: [], permissions: [], rolePresets: [], presets: {}, assignableRoles: ['sales_rep'] } : { success: true }))
  })
  await page.goto('/dev-harness/admin-users')
  await page.getByRole('button', { name: /^Edit/ }).locator('visible=true').first().click()
  const part = page.getByRole('region', { name: 'Paid as' })
  await part.getByRole('radio', { name: 'Employee (W-2)' }).click()
  // Not .check(): the made-up server keeps answering "not on file".
  await part.getByRole('checkbox').click()
  await expect.poll(() => sent.map((s) => s.method)).toEqual(['PATCH'])
  await expect(part.getByRole('checkbox')).toBeEnabled()
  await expect(part.getByText('Not saved yet.')).toBeVisible()
  expect(await part.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await expect(part).toHaveCount(0)
  expect(sent.map((s) => s.method)).toEqual(['PATCH', 'POST', 'PUT users'])
  expect(sent[1].body).toEqual({ userIds: ['u1'], paidAs: 'w2', startsOn: '2026-10-25' })
})
