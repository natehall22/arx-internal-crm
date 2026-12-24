/** @jest-environment node */
/**
 * 2026-12-23 bug (Precision, Evan, role admin): every Approve of an AI-prepared price book item failed with `tool_unknown`.
 * The review page's lookup searched only WRITE_TOOLS (9 tools); the price book, scheduling, team, forms, quote and contest
 * change tools live elsewhere in MCP_TOOLS, so they could be PREPARED but never APPROVED. These tests go through the REAL
 * person-side door (`approveAiChange`, the one the review page and its API call), never a lookup passed in by the test.
 */
import { ATTACKER_ID, BRAVO_ROW_ID, ORG_B, companyTables, createWorld, tablesInCode, type World } from '@/lib/test-helpers/breakin-harness'
import { approveAiChange, decideBatch, listPendingChanges } from '@/lib/ai-connector/changes-review'
import { CHAT_APPROVE_TOOLS, batchGroupOf, isBatchApproveTool, isChatApproveTool } from '@/lib/ai-connector/change-risk'
import { RATE_LIMITS } from '@/lib/ai-connector/config'
import { hashArgs } from '@/lib/ai-connector/crypto'
import { MCP_TOOLS, changeToolByName } from '@/lib/ai-connector/tools'
import { ToolError, type McpTool, type ToolContext } from '@/lib/ai-connector/tools/types'

let world: World
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => world.db.client }))

const ROOT = process.cwd()
const tables = tablesInCode(ROOT)
const orgTables = companyTables(ROOT)
type Row = Record<string, unknown>
const T0 = Date.UTC(2026, 11, 23, 17, 14, 0)

function build(role: string) {
  world = createWorld(tables, orgTables, role)
  const t = world.db.tables as Record<string, Row[]>
  for (const r of t.pricebooks ?? []) if (r.org_id === ORG_B) Object.assign(r, { name: 'Default Pricebook', is_default: true, retired_at: null })
  // Only the changes each test makes (the harness seeds one row per company table).
  t.ai_changes = []
  t.ai_oauth_grants = [...(t.ai_oauth_grants ?? []).filter((g) => g.id !== 'g-b'), { id: 'g-b', org_id: ORG_B, user_id: ATTACKER_ID, revoked_at: null }]
  const profile = t.users.find((u) => u.id === ATTACKER_ID) as never
  const base = { admin: world.db.client as never, profile, userId: ATTACKER_ID, orgId: ORG_B, writesAllowed: true, rate: async () => ({ ok: true as const }) }
  const ai: ToolContext = { ...base, grantId: 'g-b', clientId: 'aic_x', now: T0 }
  const me: ToolContext = { ...base, now: T0 + 60_000 }
  return { t, ai, me }
}
const reason = async (p: Promise<unknown>) => {
  try {
    await p
    return 'ok'
  } catch (e) {
    return e instanceof ToolError ? (e.reason ?? e.code) : `EXC ${String(e)}`
  }
}

describe('every change tool can reach Approve', () => {
  const changeTools = MCP_TOOLS.filter((x) => x.needsWrites && x.name !== 'confirm_change')
  it('the registry has the change tools the docs name (guards a silent drop)', () => {
    const names = changeTools.map((x) => x.name)
    for (const n of ['add_note', 'add_price_book_item', 'change_price_book_item', 'retire_price_book_item', 'save_plan_template', 'save_package', 'book_one_off_visit', 'schedule_job_crew', 'assign_visit_crew', 'set_visit_time', 'add_team_member', 'draft_saved_form', 'draft_quote', 'create_contest', 'approve_prize_request']) expect(names).toContain(n)
  })
  it.each(MCP_TOOLS.filter((x) => x.needsWrites && x.name !== 'confirm_change').map((x) => [x.name]))('%s resolves through the review lookup', (name) => {
    expect(changeToolByName(name)?.name).toBe(name)
  })
  it.each(MCP_TOOLS.filter((x) => x.needsWrites && x.name !== 'confirm_change').map((x) => [x.name]))('%s: a stored change gets past the tool lookup in approveAiChange (never tool_unknown)', async (name) => {
    const { t, me } = build('admin')
    const id = '0d8958e4-16a6-41e3-865c-6040b9b503a6'
    // Arguments the tool's schema refuses: the engine must FIND the tool, then stop at args_invalid (nothing written).
    const args = { __not_an_arg__: true }
    t.ai_changes = [{ id, org_id: ORG_B, user_id: ATTACKER_ID, grant_id: 'g-b', client_id: null, tool: name, args, args_hash: hashArgs(args), preview: { title: 'x', lines: [], links: [], recordIds: [] }, preview_hash: 'x', status: 'pending', expires_at: new Date(T0 + 30 * 60_000).toISOString(), confirmed_at: null, attempts: 0, result: null, error: null }]
    expect(await reason(approveAiChange(me, id))).toBe('args_invalid')
  })
  it('read tools and confirm_change are never approvable', () => {
    for (const x of MCP_TOOLS.filter((m) => !m.needsWrites || m.name === 'confirm_change')) expect(changeToolByName(x.name)).toBeUndefined()
  })
})

describe("Evan's case: an admin prepares and approves add_price_book_item", () => {
  it('prepare → Approve saves the item once on the default list, audited as the person', async () => {
    const { t, ai, me } = build('admin')
    const tool = changeToolByName('add_price_book_item') as McpTool
    const before = (t.pricebook_items ?? []).length
    const out = await tool.run(ai, tool.schema.parse({ name: 'Slab grade', price: 400, unit: 'lot' }) as never).catch((e) => e)
    // Some profiles do not offer the unit "lot": fall back to the item's default unit.
    const prepared = out instanceof ToolError ? await tool.run(ai, tool.schema.parse({ name: 'Slab grade', price: 400 }) as never) : out
    const fakeId = (prepared.data as { change_id: string }).change_id
    // The fake database mints short ids; production ids are UUIDs (the engine refuses anything else).
    const changeId = '2d8958e4-16a6-41e3-865c-6040b9b503a6'
    Object.assign((t.ai_changes ?? []).find((r) => r.id === fakeId)!, { id: changeId })
    expect((t.ai_changes ?? []).find((r) => r.id === changeId)?.status).toBe('pending')

    const saved = await approveAiChange(me, changeId)
    expect(saved.data.status).toBe('saved')
    expect((t.ai_changes ?? []).find((r) => r.id === changeId)?.status).toBe('applied')
    const items = (t.pricebook_items ?? []).filter((r) => r.name === 'Slab grade')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ org_id: ORG_B, unit_price: 400, pricebook_id: BRAVO_ROW_ID })
    expect((t.pricebook_items ?? []).length).toBe(before + 1)
    expect((t.ai_audit_log ?? []).some((a) => a.tool === 'change.add_price_book_item' && a.user_id === ATTACKER_ID && a.result === 'ok')).toBe(true)

    // A second tap returns the first result and writes nothing more.
    const again = await approveAiChange(me, changeId)
    expect(again.data).toMatchObject({ status: 'saved', already_saved: true })
    expect((t.pricebook_items ?? []).filter((r) => r.name === 'Slab grade')).toHaveLength(1)
  })
  it.each(['setter', 'canvasser', 'field_tech'])('a field role (%s) still cannot approve a price book change', async (role) => {
    const { t, me } = build(role)
    const tool = changeToolByName('add_price_book_item')!
    const id = '1d8958e4-16a6-41e3-865c-6040b9b503a6'
    const args = { name: 'Slab grade', price: 400 }
    t.ai_changes = [{ id, org_id: ORG_B, user_id: ATTACKER_ID, grant_id: 'g-b', client_id: null, tool: tool.name, args, args_hash: hashArgs(args), preview: { title: 'x', lines: [], links: [], recordIds: [] }, preview_hash: 'x', status: 'pending', expires_at: new Date(T0 + 30 * 60_000).toISOString(), confirmed_at: null, attempts: 0, result: null, error: null }]
    expect(await reason(approveAiChange(me, id))).not.toBe('ok')
    expect((t.pricebook_items ?? []).filter((r) => r.name === 'Slab grade')).toHaveLength(0)
  })
})

describe('approve several together (batch)', () => {
  const pend = (t: Record<string, Row[]>, id: string, tool: string, args: Record<string, unknown>, user = ATTACKER_ID) => {
    t.ai_changes = [...(t.ai_changes ?? []), { id, org_id: ORG_B, user_id: user, grant_id: 'g-b', client_id: null, tool, args, args_hash: hashArgs(args), preview: { title: 'x', lines: [], links: [], recordIds: [] }, preview_hash: 'x', status: 'pending', expires_at: new Date(T0 + 30 * 60_000).toISOString(), created_at: new Date(T0).toISOString(), confirmed_at: null, attempts: 0, result: null, error: null }]
  }
  it('each low-risk item goes through the one engine; money items are left for their own page; another person\'s id is refused', async () => {
    const { t, ai, me } = build('admin')
    const tool = changeToolByName('add_price_book_item')!
    const ids: string[] = []
    for (const [n, name] of [[0, 'Slab grade'], [1, 'Pad'], [2, 'Curb cut']] as const) {
      const out = await tool.run(ai, tool.schema.parse({ name, price: 100 + n }) as never)
      const fake = (out.data as { change_id: string }).change_id
      const id = `3d8958e4-16a6-41e3-865c-6040b9b5030${n}`
      Object.assign((t.ai_changes ?? []).find((r) => r.id === fake)!, { id, created_at: new Date(T0 + n).toISOString() })
      ids.push(id)
    }
    const money = '4d8958e4-16a6-41e3-865c-6040b9b503a6'
    pend(t, money, 'draft_invoice', { customer_id: 'x' })
    Object.assign((t.ai_changes ?? []).find((r) => r.id === money)!, { created_at: new Date(T0 + 10).toISOString() })
    const notMine = '5d8958e4-16a6-41e3-865c-6040b9b503a6'
    pend(t, notMine, 'add_price_book_item', { name: 'Theirs', price: 1 }, 'someone-else')

    const listed = await listPendingChanges(me)
    expect(listed.map((x) => [x.tool, x.batchable])).toEqual([['add_price_book_item', true], ['add_price_book_item', true], ['add_price_book_item', true], ['draft_invoice', false]])
    expect(listed[0].summary).toMatch(/^Add "Slab grade" — \$100\.00 per .+ to Default Pricebook$/)

    const res = await decideBatch(me, [...ids, money, notMine, ids[0]], 'approve')
    expect(res.filter((r) => r.status === 'saved')).toHaveLength(3)
    expect(res.find((r) => r.id === money)).toMatchObject({ ok: false, status: 'one_at_a_time' })
    expect(res.find((r) => r.id === notMine)).toMatchObject({ ok: false, status: 'refused' })
    expect((t.pricebook_items ?? []).filter((r) => ['Slab grade', 'Pad', 'Curb cut'].includes(String(r.name)))).toHaveLength(3)
    expect((t.ai_changes ?? []).find((r) => r.id === money)?.status).toBe('pending')
    expect((t.ai_changes ?? []).find((r) => r.id === notMine)?.status).toBe('pending')
    expect((t.ai_audit_log ?? []).filter((a) => a.tool === 'change.add_price_book_item')).toHaveLength(3)

    // Sent again (double tap): nothing new is written.
    await decideBatch(me, ids, 'approve')
    expect((t.pricebook_items ?? []).filter((r) => ['Slab grade', 'Pad', 'Curb cut'].includes(String(r.name)))).toHaveLength(3)
  })
  it('decline several: nothing written, each closed', async () => {
    const { t, me } = build('admin')
    pend(t, '6d8958e4-16a6-41e3-865c-6040b9b503a6', 'add_note', { customer_id: 'x', text: 'y' })
    pend(t, '7d8958e4-16a6-41e3-865c-6040b9b503a6', 'add_price_book_item', { name: 'Z', price: 1 })
    const res = await decideBatch(me, ['6d8958e4-16a6-41e3-865c-6040b9b503a6', '7d8958e4-16a6-41e3-865c-6040b9b503a6'], 'decline')
    expect(res.every((r) => r.ok && r.status === 'declined')).toBe(true)
    expect((t.ai_changes ?? []).every((r) => r.status === 'declined')).toBe(true)
  })
  it('a price list of 23 is ONE approval action; every save still counts against the daily caps', async () => {
    const { t, ai, me } = build('admin')
    const tool = changeToolByName('add_price_book_item')!
    const ids: string[] = []
    for (let n = 0; n < 23; n++) {
      const out = await tool.run(ai, tool.schema.parse({ name: `Item ${n}`, price: 100 + n }) as never)
      const id = `8d8958e4-16a6-41e3-865c-6040b9b503${String(n).padStart(2, '0')}`
      Object.assign((t.ai_changes ?? []).find((r) => r.id === (out.data as { change_id: string }).change_id)!, { id })
      ids.push(id)
    }
    const hits = new Map<string, number>()
    const counting: ToolContext = { ...me, rate: async (key, limit) => { const n = (hits.get(key) ?? 0) + 1; hits.set(key, n); return n <= limit ? { ok: true } : { ok: false, retryAfterSec: 60 } } }
    const res = await decideBatch(counting, ids, 'approve')
    expect(res.filter((r) => r.status === 'saved')).toHaveLength(23)
    expect(hits.get(`mcp:write-confirm:user:${ATTACKER_ID}`)).toBe(1)
    expect(hits.get(`mcp:write-confirm-day:user:${ATTACKER_ID}`)).toBe(23)
    // The single-approval limit is not loosened: the minute's other taps still run out at the same number, batches included.
    for (let i = 1; i < RATE_LIMITS.writeConfirmPerMinute; i++) await decideBatch(counting, ['9d8958e4-16a6-41e3-865c-6040b9b503a6'], 'approve')
    pend(t, '9d8958e4-16a6-41e3-865c-6040b9b503a7', 'add_note', { customer_id: 'x', text: 'y' })
    await expect(decideBatch(counting, ['9d8958e4-16a6-41e3-865c-6040b9b503a7'], 'approve')).rejects.toMatchObject({ reason: 'rate_limited' })
  })
})

describe('how each tool may be approved: one list, page-only unless named', () => {
  const change = MCP_TOOLS.filter((x) => x.needsWrites && x.name !== 'confirm_change').map((x) => x.name)
  it('chat is exactly three harmless tools; a tool nobody named is page-only', () => {
    expect([...CHAT_APPROVE_TOOLS]).toEqual(['add_note', 'log_contact', 'create_lead'])
    expect(change.filter(isChatApproveTool).sort()).toEqual(['add_note', 'create_lead', 'log_contact'])
    for (const n of ['some_new_tool', 'constructor', 'toString', '']) expect([isChatApproveTool(n), isBatchApproveTool(n)]).toEqual([false, false])
  })
  it('money, contract, people and customer-message tools are one at a time (change this list on purpose only)', () => {
    expect(change.filter((n) => !isBatchApproveTool(n)).sort()).toEqual(['add_cost_line', 'add_team_member', 'approve_prize_request', 'book_one_off_visit', 'create_contest', 'draft_invoice', 'draft_purchase_order', 'draft_quote', 'draft_saved_form', 'make_lot_jobs', 'reschedule_visit', 'set_visit_time'])
    expect(batchGroupOf('add_price_book_item')).toBe('New price book items')
  })
})
