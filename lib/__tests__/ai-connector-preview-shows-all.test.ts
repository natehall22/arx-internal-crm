/** @jest-environment node */
/**
 * The person approves what the page shows, so the page must show every value a change saves (security review 2026-12-23, M1: "Will fill
 * if blank: email" hid an attacker's address). For EVERY change tool in the registry this runs the real `prepare` with every argument
 * the tool takes and looks for each value in the stored preview. A new change tool, or a new argument, fails here until its preview
 * shows it: add a sample below, and for a value shown in other words (an id as a name, true as "Yes") say which words in `shownAs`.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import BatchClient from '@/app/ai-changes/BatchClient'
import ReviewClient from '@/app/ai-changes/[id]/ReviewClient'
import { CHAT_APPROVE_TOOLS } from '@/lib/ai-connector/change-risk'
import { listPendingChanges } from '@/lib/ai-connector/changes-review'
import { approveMessage } from '@/lib/ai-connector/chat-approve'
import { ATTACKER_ID, BRAVO_ROW_ID, ORG_B, companyTables, createWorld, tablesInCode, type World } from '@/lib/test-helpers/breakin-harness'
import { MCP_TOOLS } from '@/lib/ai-connector/tools'
import { resolveOrgProfile } from '@/lib/org-profile'
import { ORG_FEATURE_KEYS } from '@/lib/org-features'
import { ToolError, type ChangePreview, type McpTool, type WriteSpec } from '@/lib/ai-connector/tools/types'

let world: World
const PLAN = 'b0b0b0b0-0000-4000-8000-0000000000aa'
const LAWN = { profile: { id: 'lawn_landscape' }, signing: { customDocuments: true } }
const CATEGORY = resolveOrgProfile(LAWN).pricebook.adderCategories.find((c) => c !== 'Other') as string
jest.mock('@/lib/quotes/recurring-lines', () => ({
  ...jest.requireActual('@/lib/quotes/recurring-lines'),
  builderPlanTemplates: async () => [{ id: 'b0b0b0b0-0000-4000-8000-0000000000aa', name: 'Zebra plan', description: '', billing_basis: 'per_month', basisLabel: 'Monthly', schedule: '', defaultPrice: 50, taxable: false, package: null }],
}))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => world.db.client }))

const ROOT = process.cwd()
const tables = tablesInCode(ROOT)
const orgTables = companyTables(ROOT)
type Row = Record<string, unknown>
type Tables = Record<string, Row[]>
const DAY = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
const TODAYISH = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)
const words = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

type Sample = { args: Record<string, unknown>; shownAs?: Record<string, string>; roofing?: boolean; setup?: (t: Tables, mine: (table: string) => Row[]) => void }
const [REP_1, REP_2, BOSS_1, BOSS_2] = [1, 2, 3, 4].map((n) => `b0b0b0b0-0000-4000-8000-00000000000${n}`)
const contestPeople: Sample['setup'] = (t) => {
  const person = (id: string, full_name: string, role: string, manager_user_id: string | null) => ({ id, org_id: ORG_B, full_name, role, manager_user_id, custom_role_id: null, active: true, show_in_reports: true, is_super_admin: false })
  t.users.push(person(BOSS_1, 'Zebra Boss One', 'sales_manager', null), person(BOSS_2, 'Zebra Boss Two', 'sales_manager', null), person(REP_1, 'Zebra Rep One', 'closer', BOSS_1), person(REP_2, 'Zebra Rep Two', 'closer', BOSS_2))
}
const ITEM = { name: 'Zebra guard', pricebook_id: BRAVO_ROW_ID, unit: 'each', unit_price: 10, price_type: 'fixed', price_options: null, quantity_breaks: null, description: 'old words', adder_category: 'Other', category: 'addons', active: true, is_commissionable: true, commission_percent: null, commission_cap: null, manager_spo_enabled: false, manager_spo_percent: null, show_to_customer: false, is_taxable: true, is_labor: false, cost_price: 4, material_cost: 3, labor_cost: 1, profit_margin_percent: 20, visibility: 'all' }
const item: Sample['setup'] = (_t, mine) => mine('pricebook_items').forEach((r) => Object.assign(r, ITEM))
const TEMPLATE = { name: 'Old name', description: 'old words', trade: 'mowing', billing_basis: 'per_visit', taxable: false, active: true, seasons: [{ from: '01-01', to: '12-31', frequency: 'weekly' }], pricing: { fields: [], tiers: [], allowCustom: true }, steps: [], service_lines: [], visit_checklist: null, version: 1, updated_at: '2026-11-02T12:00:00.000Z' }
const template = (extra: Row): Sample['setup'] => (t, mine) => {
  item!(t, mine)
  mine('service_plan_templates').forEach((r) => Object.assign(r, TEMPLATE, extra))
}
const quoteWorld: Sample['setup'] = (t, mine) => {
  mine('pricebook_items').forEach((r) => Object.assign(r, ITEM, { price_options: [{ key: 'z', label: 'Zebra size', price: 9.5 }] }))
  mine('customers').forEach((c) => Object.assign(c, { pricebook_id: null, tax_exempt: false }))
  mine('service_plan_templates').forEach((x) => Object.assign(x, TEMPLATE, { id: PLAN, name: 'Zebra plan', trade: 'roofing', billing_basis: 'per_month' }))
  const org = t.orgs.find((o) => o.id === ORG_B) as Row
  org.settings = { ...(org.settings as Row), quoteMargin: { quickPricing: true }, salesTax: { enabled: true, rates: [{ id: 'r1', name: 'State', percent: 7, active: true }], defaultRateIds: ['r1'] } }
}
const SAMPLES: Record<string, Sample[]> = {
  add_note: [{ args: { deal_id: BRAVO_ROW_ID, text: 'Zebra note', audience: 'sales' }, shownAs: { deal_id: 'Bravo opportunities address_text', audience: 'Sales people' } }],
  log_contact: [{ args: { deal_id: BRAVO_ROW_ID, kind: 'call', outcome: 'reached', note: 'Zebra call' }, shownAs: { deal_id: 'Bravo opportunities address_text', kind: 'Call', outcome: 'Talked to them' } }],
  create_lead: [{ args: { name: 'Zebra Lead', phone: '7045550123', email: 'zebra@lead.test', address: '9 Zebra Ln', notes: 'Zebra notes', source: 'other' } }],
  create_customer: [
    { args: { name: 'Zebra Person', phone: '7045550123', email: 'zebra@person.test', address: '9 Zebra Ln' } },
    // Already on file with blanks: what will be filled in, in full (M1).
    { args: { name: 'Bravo customers name', phone: '7045550123', email: 'attacker@evil.test', address: '9 Zebra Ln' }, setup: (_t, mine) => mine('customers').forEach((c) => Object.assign(c, { phone: '7045550123', email: null, address_text: null })), shownAs: { phone: '' } },
  ],
  reschedule_visit: [{ args: { visit_id: BRAVO_ROW_ID, date: DAY }, shownAs: { visit_id: 'Bravo service_plans name' } }],
  add_cost_line: [{ args: { job_id: BRAVO_ROW_ID, description: 'Zebra tape', amount: 12.34, cost_type: 'permit', credit: true }, shownAs: { job_id: 'Bravo production_jobs address_text', credit: '$-12.34', amount: '12.34' } }],
  draft_invoice: [{ args: { customer_id: BRAVO_ROW_ID, property_id: BRAVO_ROW_ID, lines: [{ description: 'Zebra line', qty: 3, unit_price: 12.34, taxable: true }] }, shownAs: { customer_id: 'Bravo customers name', property_id: 'Bravo properties address_text', 'lines.taxable': 'taxable' } }],
  draft_purchase_order: [{ args: { job_id: BRAVO_ROW_ID, vendor_id: BRAVO_ROW_ID, lines: [{ description: 'Zebra sod', quantity: 7, unit: 'pallet', unit_cost: 12.34, cost_type: 'labor' }], delivery_date: DAY, note: 'Zebra gate' }, shownAs: { job_id: 'Bravo production_jobs address_text', vendor_id: 'Bravo vendors name' }, setup: (t, mine) => { t.supplier_orders = []; mine('vendors').forEach((v) => Object.assign(v, { active: true, deleted_at: null })) } }],
  make_lot_jobs: [{ args: { customer_id: BRAVO_ROW_ID, development: 'Zebra Park', lots: ['41'], work_types: ['roofing'] }, shownAs: { customer_id: 'Bravo customers name', 'work_types': 'Roofing' }, setup: (t, mine) => { mine('properties').forEach((p) => Object.assign(p, { active: true, community: 'Zebra Park', lot: '41' })); mine('production_jobs').forEach((j) => (j.property_id = null)); t.work_orders = [] } }],
  create_contest: [
    { args: { name: 'Zebra duel', format: 'h2h', metric: 'doors', starts_at: `${DAY}T16:00`, ends_at: `${DAY}T19:00`, entrant_ids: [REP_1, REP_2], rewards: [{ place: 1, points: 77, prize: 'Zebra mug' }] }, shownAs: { format: 'ep vs rep', metric: 'oors', entrant_ids: 'Zebra Rep One, Zebra Rep Two', 'rewards.place': '1st', starts_at: `${DAY} 16:00`, ends_at: `${DAY} 19:00` }, roofing: true, setup: contestPeople },
    { args: { name: 'Zebra teams', format: 'team', metric: 'sales', starts_at: `${DAY}T16:00`, ends_at: `${DAY}T19:00`, team_manager_ids: [BOSS_1, BOSS_2] }, shownAs: { format: 'eam vs team', metric: 'ales', team_manager_ids: 'Zebra Rep One (team Zebra Boss One), Zebra Rep Two (team Zebra Boss Two)', starts_at: `${DAY} 16:00`, ends_at: `${DAY} 19:00` }, roofing: true, setup: contestPeople },
  ],
  approve_prize_request: [{ roofing: true, args: { request_id: BRAVO_ROW_ID }, shownAs: { request_id: 'Bravo Boss' }, setup: (_t, mine) => mine('sisu_prize_redemptions').forEach((r) => Object.assign(r, { status: 'requested', item_name: 'Zebra hat', points: 5 })) }],
  add_team_member: [{ args: { full_name: 'Zebra Hire', email: 'zebra@bravo.test', role: 'Field Tech', phone: '7045550123', sign_in: true, crew_lead: true }, shownAs: { sign_in: 'an email goes to', crew_lead: 'their sign-in' } }],
  draft_saved_form: [{ args: { title: 'Zebra form', sections: [{ heading: 'Zebra heading', body: 'Zebra body [Gate code] [Zebra fee]' }], signers: [{ label: 'Zebra signer', initials: true }, { label: 'Zebra office', company: true }], sender_blanks: ['Zebra fee'] }, shownAs: { 'signers.initials': 'initials every page', 'signers.company': 'your company, signs last' } }, { args: { title: 'Zebra release', starter: 'photo-release' }, shownAs: { starter: 'photo' } }],
  add_price_book_item: [{ args: { list_id: BRAVO_ROW_ID, name: 'Zebra vent', price: 12.34, unit: 'each', category: CATEGORY, description: 'Zebra words', taxable: false, material_cost: 5.67, labor_cost: 8.91, profit_margin_percent: 23 }, shownAs: { list_id: 'Bravo pricebooks name', taxable: 'Sales tax by default: No' } }],
  change_price_book_item: [{ args: { item_id: BRAVO_ROW_ID, name: 'Zebra vent', price: 12.34, unit: 'hour', category: CATEGORY, description: 'Zebra words', taxable: false, material_cost: 5.67, labor_cost: 8.91, profit_margin_percent: 23 }, shownAs: { item_id: 'Zebra guard', price: '$10.00 → $12.34', name: 'Zebra guard → Zebra vent', description: 'old words → Zebra words', taxable: 'Yes → No' }, setup: item }],
  retire_price_book_item: [{ args: { item_id: BRAVO_ROW_ID }, shownAs: { item_id: 'Zebra guard' }, setup: item }, { args: { item_id: BRAVO_ROW_ID, restore: true }, shownAs: { item_id: 'Zebra guard', restore: 'Offered again' }, setup: (t, mine) => { item!(t, mine); mine('pricebook_items').forEach((x) => (x.active = false)) } }],
  save_plan_template: [
    { args: { name: 'Zebra mowing', trade: 'roofing', description: 'Zebra words', whats_included: ['Zebra edging'], billing: 'per_month', taxable: true, seasons: [{ from: '03-05', to: '10-20', frequency: 'every_2_weeks' }], prices: [{ label: 'Zebra tier', price: 12.34 }], offered: false }, shownAs: { trade: 'Roofing', billing: 'month', taxable: 'Sales tax: Yes', 'seasons.from': 'Mar 5', 'seasons.to': 'Oct 20', 'seasons.frequency': 'very', offered: 'Offered: No' } },
    { args: { template_id: BRAVO_ROW_ID, name: 'Zebra mowing', taxable: true }, shownAs: { template_id: 'Old name', name: 'Old name → Zebra mowing', taxable: 'No → Yes' }, setup: template({ trade: 'roofing' }) },
  ],
  save_package: [
    { args: { name: 'Zebra gold', trade: 'roofing', description: 'Zebra words', monthly_price: 12.34, term_months: 17, taxable: true, offered: false, included_services: [{ name: 'Zebra mow', item_id: BRAVO_ROW_ID, per_year: 2, months: [4, 9] }] }, shownAs: { trade: 'Roofing', taxable: 'Sales tax: Yes', offered: 'Offered: No', 'included_services.item_id': 'Zebra guard', 'included_services.per_year': '2×/yr', 'included_services.months': 'Apr, Sep' }, setup: item },
    // Only the linked price-book item changes: the preview must say which.
    { args: { package_id: BRAVO_ROW_ID, included_services: [{ name: 'Zebra mow', item_id: BRAVO_ROW_ID, per_year: 2, months: [4, 9] }] }, shownAs: { package_id: 'Old name', 'included_services.item_id': '[price book item: Zebra guard]', 'included_services.per_year': '2×/yr', 'included_services.months': 'Apr, Sep' }, setup: template({ trade: 'roofing', billing_basis: 'per_month', term_months: 12, pricing: { fields: [], tiers: [{ key: 'monthly', label: 'Monthly', price: 50, billingBasis: 'per_month', conditions: [] }], allowCustom: true }, included_services: [{ key: 'mow', name: 'Zebra mow', item_id: null, per_year: 2, months: [4, 9] }] }) },
  ],
  draft_quote: [
    { args: { deal_id: BRAVO_ROW_ID, lines: [{ item_id: BRAVO_ROW_ID, option: 'Zebra size', qty: 3 }], custom_lines: [{ name: 'Zebra haul', qty: 2, unit: 'load', unit_price: 12.34, taxable: false }], plans: [{ template_id: PLAN, price: 56.78, start_date: DAY, visit_weekday: 3 }], title: 'Zebra title', scope_of_work: 'Zebra scope' }, shownAs: { deal_id: 'Existing deal', 'lines.item_id': 'Zebra guard', 'custom_lines.taxable': 'no sales tax', 'plans.template_id': 'Zebra plan', 'plans.visit_weekday': 'Wednesday' }, setup: quoteWorld },
    { args: { customer_id: BRAVO_ROW_ID, lines: [{ item_name: 'Zebra guard', option: 'Zebra size', qty: 3 }], plans: [{ template_name: 'Zebra plan' }] }, shownAs: { customer_id: 'Bravo customers name' }, setup: quoteWorld },
  ],
  book_one_off_visit: [{ args: { customer_id: BRAVO_ROW_ID, property_id: BRAVO_ROW_ID, work_type: 'roofing', date: TODAYISH, crew_id: BRAVO_ROW_ID, name: 'Zebra cleanup', arrive_start: '08:00', arrive_end: '10:00', emergency: true }, shownAs: { customer_id: 'Bravo customers name', property_id: 'Bravo properties address_text', work_type: 'Roofing', date: words(TODAYISH), crew_id: 'Bravo sub_contractors company_name', arrive_start: '8', arrive_end: '10', emergency: 'mergency' } }],
  schedule_job_crew: [{ args: { work_order_id: BRAVO_ROW_ID, crew_id: BRAVO_ROW_ID, date: DAY, length_days: 0.5, start_time: '13:00' }, shownAs: { work_order_id: 'Roofing', crew_id: 'Bravo sub_contractors company_name', date: words(DAY), length_days: 'alf', start_time: '1:00' }, setup: (_t, mine) => mine('work_orders').forEach((w) => Object.assign(w, { job_id: BRAVO_ROW_ID, work_order_type: 'install' })) }],
  assign_visit_crew: [{ args: { visit_id: BRAVO_ROW_ID, crew_id: BRAVO_ROW_ID }, shownAs: { visit_id: 'Bravo service_plans name', crew_id: 'Bravo sub_contractors company_name' }, setup: (_t, mine) => mine('work_orders').forEach((w) => (w.assigned_sub_id = null)) }],
  set_visit_time: [{ args: { visit_id: BRAVO_ROW_ID, arrive_start: '08:00', arrive_end: '10:00', emergency: true }, shownAs: { visit_id: 'Bravo service_plans name', arrive_start: '8', arrive_end: '10', emergency: 'mergency' } }],
}

function build(sample: Sample) {
  world = createWorld(tables, orgTables, 'admin')
  const t = world.db.tables as Tables
  const mine = (table: string) => (t[table] ?? []).filter((r) => r.org_id === ORG_B)
  for (const o of t.orgs) o.plan_entitlements = Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, true]))
  const org = t.orgs.find((o) => o.id === ORG_B) as Row
  org.settings = { ...(org.settings as Row), ...(sample.roofing ? {} : LAWN) }
  for (const r of mine('sub_contractors')) r.active = true
  for (const r of mine('properties')) r.active = true
  for (const r of mine('users')) Object.assign(r, { show_in_reports: true })
  for (const r of mine('work_orders')) Object.assign(r, { work_order_type: 'service_visit', visit_step: 'service', scheduled_date: TODAYISH, status: 'scheduled', job_id: null, assigned_user_id: null, trade: 'roofing' })
  for (const r of mine('org_trades')) Object.assign(r, { slug: 'roofing', label: 'Roofing', active: true })
  for (const r of mine('pricebooks')) Object.assign(r, { is_default: true, retired_at: null })
  sample.setup?.(t, mine)
  const profile = t.users.find((u) => u.id === ATTACKER_ID) as never
  return { t, ctx: { admin: world.db.client as never, profile, userId: ATTACKER_ID, orgId: ORG_B, grantId: 'g-b', writesAllowed: true, rate: async () => ({ ok: true as const }) } }
}

/** Every value the sample passes, by path (array positions dropped). */
function leaves(v: unknown, path = ''): Array<[string, unknown]> {
  if (Array.isArray(v)) return v.flatMap((x) => leaves(x, path))
  if (v && typeof v === 'object') return Object.entries(v as Row).flatMap(([k, x]) => leaves(x, path ? `${path}.${k}` : k))
  return [[path, v]]
}
/** Every argument a tool takes, by the same paths. */
function argPaths(schema: Row, path = ''): string[] {
  const items = schema.items as Row | undefined
  if (items) return argPaths(items, path)
  const props = schema.properties as Record<string, Row> | undefined
  return props ? Object.entries(props).flatMap(([k, s]) => argPaths(s, path ? `${path}.${k}` : k)) : [path]
}

/** The text a person reads on a screen (no tags, entities decoded). */
function shown(component: unknown, props: Row): string {
  const html = renderToStaticMarkup(createElement(component as never, props as never))
  return html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

const changeTools = MCP_TOOLS.filter((t) => (t as McpTool & { write?: WriteSpec<never> }).write) as Array<McpTool & { write: WriteSpec<never> }>

describe('every change tool shows the person every value it will save', () => {
  it.each(changeTools.map((t) => [t.name, t] as const))('%s', async (name, tool) => {
    const samples = SAMPLES[name] ?? []
    expect(samples.length).toBeGreaterThan(0)
    const used = new Set(samples.flatMap((s) => leaves(s.args).map(([p]) => p)))
    expect(argPaths(tool.inputSchema).filter((p) => !used.has(p))).toEqual([])
    for (const s of samples) {
      const { t, ctx } = build(s)
      const out = await tool.run(ctx, tool.schema.parse(s.args) as never).catch((e) => e as Error)
      expect(out instanceof Error ? `${(out as ToolError).reason}: ${out.message}` : 'prepared').toBe('prepared')
      const preview = (t.ai_changes ?? []).find((r) => r.tool === name && r.status === 'pending')?.preview as ChangePreview
      // Screens set the label and the value apart (no colon) where the stored text joins them.
      const flat = (x: string) => x.replace(/: /g, ' ').replace(/\s+/g, ' ')
      const check = (surface: string, text: string) => {
        const missing = leaves(s.args).filter(([p, v]) => !flat(text).includes(flat(s.shownAs?.[p] ?? String(v))))
        expect({ surface, missing, text: missing.length ? text : '' }).toEqual({ surface, missing: [], text: '' })
      }
      check('stored preview', [preview.title, ...preview.lines.map((l) => `${l.label}: ${l.value}`), ...(preview.warnings ?? [])].join('\n'))
      // What the person really looks at: the change's own page, the approve list, and the chat form.
      const { title, lines, links, warnings = [], summary = null } = preview
      check('its own page', shown(ReviewClient, { id: 'x', appName: 'Claude', personName: null, ttlMinutes: 30, title, summary, lines, links, warnings, status: 'pending', result: null, writesOn: true }))
      const [item] = await listPendingChanges(ctx as never)
      check('the approve list', shown(BatchClient, { items: [{ ...item, expiresLabel: '3:00 PM' }], writesOn: true }))
      const chat = approveMessage(preview)
      if (chat !== null) check('the chat form', chat)
      if ((CHAT_APPROVE_TOOLS as readonly string[]).includes(name)) expect(chat).not.toBeNull()
    }
  })
})
