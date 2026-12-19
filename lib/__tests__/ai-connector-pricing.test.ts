/** @jest-environment node */
/**
 * AI connector — price book + plan template / package tools (owner, 2026-12-18). On the shared break-in harness: company B's
 * person with company A's ids, field roles, people without the screen's edit gate, cost fields without financial access, and
 * what the preview shows (old → new) and what a save writes (through the screens' own writers).
 */
import { ATTACKER_ID, BRAVO_ROW_ID, LEAK_PATTERNS, ORG_B, VICTIM_ID, companyTables, createWorld, tablesInCode, type World } from '@/lib/test-helpers/breakin-harness'
import { capResult } from '@/lib/ai-connector/mcp'
import { MCP_TOOLS } from '@/lib/ai-connector/tools'
import { ToolError, type McpTool, type ToolContext } from '@/lib/ai-connector/tools/types'
import { canSeeFinancials } from '@/lib/financials-access'

let world: World
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => world.db.client }))

const ROOT = process.cwd()
const tables = tablesInCode(ROOT)
const orgTables = companyTables(ROOT)
type Row = Record<string, unknown>

function build(role: string) {
  world = createWorld(tables, orgTables, role)
  const w = world
  const t = w.db.tables as Record<string, Row[]>
  // B's own price book: one default list and one live item with known values.
  for (const r of t.pricebooks ?? []) if (r.org_id === ORG_B) Object.assign(r, { name: 'Standard', is_default: true, retired_at: null })
  for (const r of t.pricebook_items ?? [])
    if (r.org_id === ORG_B)
      Object.assign(r, { name: 'Gutter guard', pricebook_id: BRAVO_ROW_ID, unit: 'each', unit_price: 10, price_type: 'fixed', price_options: null, description: null, adder_category: 'Other', category: 'addons', active: true, is_commissionable: true, commission_percent: null, commission_cap: null, manager_spo_enabled: false, manager_spo_percent: null, show_to_customer: false, is_taxable: true, is_labor: false, cost_price: 4, material_cost: 3, labor_cost: 1, profit_margin_percent: 20 })
  for (const r of t.org_trades ?? []) if (r.org_id === ORG_B) Object.assign(r, { slug: 'lawn_care', label: 'Lawn care', active: true, sort: 1 })
  const profile = t.users.find((u) => u.id === ATTACKER_ID) as never
  const ctx: ToolContext = { admin: w.db.client as never, profile, userId: ATTACKER_ID, orgId: ORG_B, grantId: 'g-b', writesAllowed: true, rate: async () => ({ ok: true as const }) }
  return { w, t, ctx }
}

async function run(tool: McpTool, ctx: ToolContext, args: unknown): Promise<{ text: string; error: boolean }> {
  try {
    const out = await tool.run(ctx, tool.schema.parse(args) as never)
    return { text: capResult(out.data), error: false }
  } catch (e) {
    return { text: e instanceof ToolError ? e.message : `EXCEPTION ${String(e)}`, error: true }
  }
}
const byName = (n: string) => MCP_TOOLS.find((t) => t.name === n) as McpTool & { write?: { prepare: (c: ToolContext, a: never) => Promise<{ lines: Array<{ label: string; value: string }>; warnings?: string[] }>; apply: (c: ToolContext, a: never, id: string) => Promise<{ summary: string }> } }
const crmWrites = (w: World) => w.db.writes.filter((x) => x.table !== 'ai_changes' && x.table !== 'ai_rate_hits')
const WRITE_TOOLS = ['add_price_book_item', 'change_price_book_item', 'retire_price_book_item', 'save_plan_template', 'save_package']

describe('registered as the owner decided', () => {
  it('two read tools and five change tools; changes only prepare; strict schemas', () => {
    for (const n of ['list_price_book', 'list_plan_templates']) expect(byName(n).readOnly).toBe(true)
    for (const n of WRITE_TOOLS) {
      expect(byName(n).readOnly).toBe(false)
      expect(byName(n).needsWrites).toBe(true)
      expect(byName(n).description).toContain('Nothing is saved until the PERSON opens that link')
    }
    expect(MCP_TOOLS.map((t) => t.name).filter((n) => /delete|remove/.test(n))).toEqual([])
    expect(byName('add_price_book_item').schema.safeParse({ name: 'x', price: 1, org_id: 'x' }).success).toBe(false)
  })
})

describe("company B's admin with company A's ids", () => {
  it.each([
    ['list_price_book', { list_id: VICTIM_ID }],
    ['list_price_book', {}],
    ['list_price_book', { include_retired: true }],
    ['list_plan_templates', {}],
    ['add_price_book_item', { list_id: VICTIM_ID, name: 'Ridge vent', price: 5 }],
    ['change_price_book_item', { item_id: VICTIM_ID, name: 'x' }],
    ['retire_price_book_item', { item_id: VICTIM_ID, restore: true }],
    ['save_plan_template', { template_id: VICTIM_ID, prices: [{ label: 'Std', price: 1 }] }],
    ['save_package', { package_id: VICTIM_ID, name: 'x' }],
    ['save_package', { name: 'Gold', monthly_price: 50, included_services: [{ name: 'Mow', item_id: VICTIM_ID, per_year: 4, months: [4, 5, 6, 7] }] }],
  ] as Array<[string, unknown]>)('%s %j: nothing of A read or returned; nothing written', async (name, args) => {
    const { w, ctx } = build('admin')
    const res = await run(byName(name), ctx, args)
    expect(res.text).not.toMatch(/EXCEPTION/)
    for (const p of LEAK_PATTERNS) expect(res.text).not.toContain(p)
    expect(w.readsOfA).toEqual([])
    expect(crmWrites(w)).toEqual([])
  })
  it('A ids are refused (not blind): the same calls on B ids prepare', async () => {
    const { w, ctx } = build('admin')
    expect((await run(byName('change_price_book_item'), ctx, { item_id: VICTIM_ID, price: 12.5 })).error).toBe(true)
    const own = await run(byName('change_price_book_item'), ctx, { item_id: BRAVO_ROW_ID, price: 12.5 })
    expect(own.text).toContain('waiting_for_the_person_to_approve_nothing_saved')
    expect(crmWrites(w)).toEqual([])
  })
})

describe('field roles and people without the edit gate', () => {
  it.each(['setter', 'canvasser', 'inside_sales', 'field_tech'])('%s: every pricing tool is refused, nothing prepared', async (role) => {
    const { w, t, ctx } = build(role)
    for (const [name, args] of [
      ['list_price_book', {}],
      ['list_plan_templates', {}],
      ['add_price_book_item', { name: 'Ridge vent', price: 5 }],
      ['change_price_book_item', { item_id: BRAVO_ROW_ID, price: 1 }],
      ['retire_price_book_item', { item_id: BRAVO_ROW_ID }],
      ['save_plan_template', { name: 'Mowing', trade: 'general', seasons: [{ from: '01-01', to: '12-31', frequency: 'weekly' }] }],
      ['save_package', { name: 'Gold', monthly_price: 50, included_services: [{ name: 'Mow', per_year: 4, months: [4, 5, 6, 7] }] }],
    ] as Array<[string, unknown]>) {
      const res = await run(byName(name), ctx, args)
      expect(`${name}: ${res.error}`).toBe(`${name}: true`)
      expect(res.text).not.toMatch(/Gutter guard|\$10/)
    }
    expect(crmWrites(w)).toEqual([])
    expect((t.ai_changes ?? []).filter((r) => WRITE_TOOLS.includes(String(r.tool)))).toEqual([])
  })
  it.each(['operations', 'closer', 'sales_rep'])('%s cannot change the price book (the editor\'s write gate)', async (role) => {
    const { w, ctx } = build(role)
    for (const [name, args] of [
      ['add_price_book_item', { name: 'Ridge vent', price: 5 }],
      ['change_price_book_item', { item_id: BRAVO_ROW_ID, price: 1 }],
      ['retire_price_book_item', { item_id: BRAVO_ROW_ID }],
    ] as Array<[string, unknown]>) expect(`${name}: ${(await run(byName(name), ctx, args)).error}`).toBe(`${name}: true`)
    expect(crmWrites(w)).toEqual([])
  })
  it.each(['sales_manager', 'operations', 'regional_manager', 'closer'])('%s cannot change plan templates or packages (admin / owner only)', async (role) => {
    const { w, ctx } = build(role)
    const a = await run(byName('save_plan_template'), ctx, { template_id: BRAVO_ROW_ID, name: 'Renamed' })
    const b = await run(byName('save_package'), ctx, { name: 'Gold', monthly_price: 50, included_services: [{ name: 'Mow', per_year: 4, months: [4, 5, 6, 7] }] })
    expect(a.error && b.error).toBe(true)
    expect(crmWrites(w)).toEqual([])
  })
})

describe('cost fields follow reports:financials (the batch-12 rule)', () => {
  it('someone who may edit the price book but not see money cannot set costs, and never sees them', async () => {
    const { w, ctx } = build('sales_manager')
    const fin = await canSeeFinancials(w.db.client as never, { id: ATTACKER_ID, role: 'sales_manager', custom_role_id: (ctx.profile as { custom_role_id?: string | null }).custom_role_id ?? null })
    const withCost = await run(byName('add_price_book_item'), ctx, { name: 'Ridge vent', price: 5, material_cost: 2 })
    const change = await run(byName('change_price_book_item'), ctx, { item_id: BRAVO_ROW_ID, name: 'Gutter guard XL' })
    const list = await run(byName('list_price_book'), ctx, {})
    expect(fin).toBe(false) // a sales manager has no reports:financials by default
    expect(withCost.error).toBe(true)
    expect(withCost.text).toMatch(/financial access/)
    expect(change.error).toBe(false)
    expect(change.text).not.toMatch(/cost|margin|\$3\.00|\$4\.00/i)
    expect(list.text).not.toMatch(/material_cost|cost_price|profit_margin/)
    expect(crmWrites(w)).toEqual([])
  })
  it('an admin with money access sees and sets them', async () => {
    const { ctx } = build('admin')
    const res = await run(byName('change_price_book_item'), ctx, { item_id: BRAVO_ROW_ID, material_cost: 5 })
    expect(res.text).toContain('Material cost')
    expect(res.text).toContain('$3.00 → $5.00')
    expect(res.text).toContain('$4.00 → $6.00') // cost = material + labor, as the editor saves it
  })
})

describe('preview = what the screen writer saves', () => {
  it('a price change shows old → new for the price only, warns about sent quotes, and saves only that', async () => {
    const { t, ctx } = build('admin')
    const tool = byName('change_price_book_item')
    const p = await tool.write!.prepare(ctx, { item_id: BRAVO_ROW_ID, price: 12.5 } as never)
    expect(p.lines).toEqual([
      { label: 'Item', value: 'Gutter guard' },
      { label: 'Price list', value: 'Standard (default)' },
      { label: 'Price', value: '$10.00 → $12.50' },
    ])
    expect(p.warnings!.join(' ')).toMatch(/Quotes already sent keep the prices/)
    const before = { ...(t.pricebook_items.find((r) => r.id === BRAVO_ROW_ID && r.org_id === ORG_B) as Row) }
    await tool.write!.apply(ctx, { item_id: BRAVO_ROW_ID, price: 12.5 } as never, 'chg-1')
    const after = t.pricebook_items.find((r) => r.id === BRAVO_ROW_ID && r.org_id === ORG_B) as Row
    expect(Number(after.unit_price)).toBe(12.5)
    for (const k of ['name', 'unit', 'adder_category', 'is_taxable', 'show_to_customer', 'material_cost', 'labor_cost', 'cost_price', 'active', 'pricebook_id']) expect(`${k}: ${after[k]}`).toBe(`${k}: ${before[k]}`)
  })
  it('approval re-checks: a price changed on screen after the preview changes the preview (the engine then refuses changed_since_preview)', async () => {
    const { previewHash } = await import('@/lib/ai-connector/changes')
    const { t, ctx } = build('admin')
    const tool = byName('change_price_book_item')
    const first = await tool.write!.prepare(ctx, { item_id: BRAVO_ROW_ID, price: 12.5 } as never)
    Object.assign(t.pricebook_items.find((r) => r.org_id === ORG_B) as Row, { unit_price: 11 })
    const again = await tool.write!.prepare(ctx, { item_id: BRAVO_ROW_ID, price: 12.5 } as never)
    expect(previewHash(again as never)).not.toBe(previewHash(first as never))
  })
  describe('unbilled time-and-materials time is priced from the current item (review Medium)', () => {
    const NOT_CHANGED = 'Quotes, invoices and plans already made are not changed.'
    const UNBILLED = /Time not yet billed on jobs that use this rate bills at the new price/
    const prep = async (ctx: ToolContext) => (await byName('change_price_book_item').write!.prepare(ctx, { item_id: BRAVO_ROW_ID, price: 12.5 } as never)).warnings!.join(' ')
    const noJobRate = (t: Record<string, Row[]>) => { for (const r of t.production_jobs ?? []) if (r.org_id === ORG_B) r.hourly_rate_item_id = null }
    it('a plain item keeps the "not changed" sentence', async () => {
      const { t, ctx } = build('admin')
      noJobRate(t)
      const w = await prep(ctx)
      expect(w).toContain(NOT_CHANGED)
      expect(w).not.toMatch(UNBILLED)
    })
    it('an hour-unit item (machines) warns', async () => {
      const { t, ctx } = build('admin')
      noJobRate(t)
      Object.assign(t.pricebook_items.find((r) => r.org_id === ORG_B) as Row, { unit: 'hour' })
      const w = await prep(ctx)
      expect(w).toMatch(UNBILLED)
      expect(w).not.toContain(NOT_CHANGED)
    })
    it('the trip-charge item warns', async () => {
      const { t, ctx } = build('admin')
      noJobRate(t)
      const org = t.orgs.find((o) => o.id === ORG_B) as Row
      org.settings = { ...(org.settings as object), hourlyBilling: { travel: 'trip_charge', tripChargeItemId: BRAVO_ROW_ID } }
      org.hb = (org.settings as Row).hourlyBilling
      expect(await prep(ctx)).toMatch(UNBILLED)
    })
    it("a job's labor-rate item warns", async () => {
      const { t, ctx } = build('admin')
      noJobRate(t)
      Object.assign(t.production_jobs.find((r) => r.org_id === ORG_B) as Row, { hourly_rate_item_id: BRAVO_ROW_ID })
      expect(await prep(ctx)).toMatch(UNBILLED)
    })
    it('a name-only change carries neither price warning', async () => {
      const { ctx } = build('admin')
      const p = await byName('change_price_book_item').write!.prepare(ctx, { item_id: BRAVO_ROW_ID, name: 'Gutter guard XL' } as never)
      expect(p.warnings!.join(' ')).not.toMatch(UNBILLED)
    })
  })
  it('re-saving the same size options is no change (no "X → X" line)', async () => {
    const { t, ctx } = build('admin')
    Object.assign(t.pricebook_items.find((r) => r.org_id === ORG_B) as Row, { price_options: [{ key: 's', label: 'Small', price: '45.00' }], unit_price: 45 })
    const p = await byName('change_price_book_item').write!.prepare(ctx, { item_id: BRAVO_ROW_ID, name: 'Gutter guard XL' } as never)
    expect(p.lines.map((l) => l.label)).toEqual(['Item', 'Price list', 'Name'])
  })
  it('a retire works on an item whose active flag is blank (counted as active)', async () => {
    const { t, ctx } = build('admin')
    const row = t.pricebook_items.find((r) => r.org_id === ORG_B) as Row
    row.active = null
    await byName('retire_price_book_item').write!.apply(ctx, { item_id: BRAVO_ROW_ID } as never, 'chg-n')
    expect(row.active).toBe(false)
  })
  it('list_price_book: search is literal (% and _ match only themselves)', async () => {
    const { ctx } = build('admin')
    expect((await run(byName('list_price_book'), ctx, { search: '%' })).text).not.toContain('Gutter guard')
    expect((await run(byName('list_price_book'), ctx, { search: 'gutter' })).text).toContain('Gutter guard')
  })
  it('an item priced by size options is refused (prices change on the screen)', async () => {
    const { t, ctx } = build('admin')
    Object.assign(t.pricebook_items.find((r) => r.org_id === ORG_B) as Row, { price_options: [{ key: 's', label: 'Small', price: 45 }] })
    const res = await run(byName('change_price_book_item'), ctx, { item_id: BRAVO_ROW_ID, price: 50 })
    expect(res.text).toMatch(/size options/)
  })
  it('retire sets active false (nothing deleted); a second retire is refused; restore brings it back', async () => {
    const { w, t, ctx } = build('admin')
    const tool = byName('retire_price_book_item')
    await tool.write!.apply(ctx, { item_id: BRAVO_ROW_ID } as never, 'chg-2')
    const row = t.pricebook_items.find((r) => r.id === BRAVO_ROW_ID && r.org_id === ORG_B) as Row
    expect(row.active).toBe(false)
    expect(w.db.writes.some((x) => x.table === 'pricebook_items' && (x as { op?: string }).op === 'delete')).toBe(false)
    expect((await run(tool, ctx, { item_id: BRAVO_ROW_ID })).text).toMatch(/already retired/)
    expect((await run(byName('change_price_book_item'), ctx, { item_id: BRAVO_ROW_ID, price: 1 })).text).toMatch(/retired/)
    await tool.write!.apply(ctx, { item_id: BRAVO_ROW_ID, restore: true } as never, 'chg-3')
    expect(row.active).toBe(true)
  })
  it('a unit the company does not offer is refused', async () => {
    const { ctx } = build('admin')
    expect((await run(byName('add_price_book_item'), ctx, { name: 'x', price: 1, unit: 'parsec' })).text).toMatch(/not offered/)
  })
  it('a new item goes on the default list with the editor\'s defaults', async () => {
    const { t, ctx } = build('admin')
    const tool = byName('add_price_book_item')
    const p = await tool.write!.prepare(ctx, { name: 'Ridge vent', price: 7.25 } as never)
    expect(p.lines.find((l) => l.label === 'Price list')!.value).toBe('Standard (default)')
    expect(p.lines.find((l) => l.label === 'Price')!.value).toBe('$7.25 per each')
    await tool.write!.apply(ctx, { name: 'Ridge vent', price: 7.25 } as never, 'chg-4')
    const made = t.pricebook_items.find((r) => r.name === 'Ridge vent') as Row
    expect(made).toMatchObject({ org_id: ORG_B, pricebook_id: BRAVO_ROW_ID, unit_price: 7.25, active: true, is_adder: true, item_type: 'addon' })
  })
})

describe('plan templates and packages', () => {
  const pkg = { name: 'Gold', monthly_price: 89, term_months: 12, included_services: [{ name: 'Mowing', per_year: 28, months: [3, 4, 5, 6, 7, 8, 9, 10] }] }
  it('a new package saves as one template with a flat monthly price; sold plans are never touched', async () => {
    const { w, t, ctx } = build('admin')
    const tool = byName('save_package')
    const p = await tool.write!.prepare(ctx, pkg as never)
    expect(p.lines.find((l) => l.label === 'Monthly price')!.value).toMatch(/\$89\.00 per month/)
    expect(p.lines.find((l) => l.label === 'Included services')!.value).toContain('Mowing 28×/yr')
    const res = await tool.write!.apply(ctx, pkg as never, 'chg-5')
    expect(res.summary).toMatch(/Package "Gold" added/)
    const made = (t.service_plan_templates ?? []).find((r) => r.name === 'Gold') as Row
    expect(made).toMatchObject({ org_id: ORG_B, billing_basis: 'per_month', trade: 'lawn_care' })
    expect((made.pricing as { tiers: Array<{ price: number; billingBasis: string }> }).tiers).toEqual([expect.objectContaining({ price: 89, billingBasis: 'per_month' })])
    expect(w.db.writes.filter((x) => x.table === 'service_plans')).toEqual([])
  })
  it('a template change previews old → new, says sold plans keep their copy, and writes only the template', async () => {
    const { w, t, ctx } = build('admin')
    const tpl = (t.service_plan_templates ?? []).find((r) => r.org_id === ORG_B) as Row
    Object.assign(tpl, { name: 'Weekly mowing', trade: 'general', billing_basis: 'per_visit', seasons: [{ from: '01-01', to: '12-31', frequency: 'weekly' }], pricing: { fields: [], tiers: [{ key: 'std', label: 'Standard', price: 45, billingBasis: 'per_visit', conditions: [] }], allowCustom: true }, steps: [], service_lines: [], active: true, version: 1, included_services: [], term_months: null })
    const tool = byName('save_plan_template')
    const p = await tool.write!.prepare(ctx, { template_id: BRAVO_ROW_ID, prices: [{ label: 'Standard', price: 50 }] } as never)
    expect(p.lines.find((l) => l.label === 'Price rules')!.value).toBe('Standard $45.00 per visit → Standard $50.00 per visit')
    expect(p.warnings!.join(' ')).toMatch(/Plans already sold keep their copy/)
    await tool.write!.apply(ctx, { template_id: BRAVO_ROW_ID, prices: [{ label: 'Standard', price: 50 }] } as never, 'chg-6')
    expect((tpl.pricing as { tiers: Array<{ key: string; price: number }> }).tiers).toEqual([expect.objectContaining({ key: 'std', price: 50 })])
    expect(w.db.writes.filter((x) => x.table === 'service_plans')).toEqual([])
    // Nothing left to change: refused, not an empty preview.
    expect((await run(tool, ctx, { template_id: BRAVO_ROW_ID, prices: [{ label: 'Standard', price: 50 }] })).text).toMatch(/Nothing to change/)
    // The wrong tool for the kind is refused.
    expect((await run(byName('save_package'), ctx, { package_id: BRAVO_ROW_ID, monthly_price: 10 })).text).toMatch(/not a package/)
  })
})
