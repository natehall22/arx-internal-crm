/** @jest-environment node */
/**
 * Approve in the AI chat (owner 2026-12-23, cut back after the security review H1). Our server cannot tell a person's answer from
 * one the AI app made up, so a form is offered and accepted only when ALL hold: tool on the short server list, company switch on
 * (default off), this connection consented to this tool, the whole change fits. Everything else gets the CRM link.
 */
import { randomUUID } from 'crypto'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { createAuthCode, exchangeCode } from '@/lib/ai-connector/store'
import { handleMcpPost } from '@/lib/ai-connector/mcp'
import { mcpResource } from '@/lib/ai-connector/urls'
import { chatConsentScopes } from '@/lib/ai-connector/change-risk'
import { loadChatApproveOn } from '@/lib/ai-connector/chat-approve'
import { resetPublicEstimateRateLimitForTests } from '@/lib/public-estimate-rate-limit'

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-key'

const applied: string[] = []
jest.mock('@/lib/ai-connector/tools', () => {
  const { z: zod } = require('zod')
  const { writeTool } = require('@/lib/ai-connector/changes')
  const mk = (name: string) =>
    writeTool({
      name,
      title: name,
      description: 'test',
      inputSchema: { type: 'object' },
      schema: zod.object({ text: zod.string() }).strict(),
      write: {
        idempotent: true,
        async prepare(_c: unknown, a: { text: string }) {
          return { title: `Add "${a.text}"`, lines: [{ label: 'Note', value: a.text }], links: [], recordIds: [] }
        },
        async apply(_c: unknown, a: { text: string }) {
          applied.push(`${name}:${a.text}`)
          return { summary: `Saved ${a.text}`, links: [], recordIds: ['rec-1'] }
        },
      },
    })
  const all = [mk('add_note'), mk('draft_invoice'), mk('add_price_book_item'), mk('create_lead')]
  const by = (n: string) => all.find((t) => t.name === n)
  return { MCP_TOOLS: all, toolByName: by, changeToolByName: by }
})

const ORG = 'org-a'
const USER = 'user-1'
const ORIGIN = 'https://acme.crm.test'
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback'
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
const T0 = Date.UTC(2026, 11, 23, 17, 0, 0)
const MODERN = '2026-07-28'

async function connect(db: ReturnType<typeof createFakeDb>, user = USER, consent: string[] = chatConsentScopes()) {
  const admin = db.client as never
  const code = await createAuthCode(admin, { clientId: 'aic_1', orgId: ORG, userId: user, redirectUri: CLAUDE, codeChallenge: CHALLENGE, resource: mcpResource(ORIGIN), scopes: ['crm:read', 'crm:write', ...consent] }, T0)
  const r = await exchangeCode(admin, { code, clientId: 'aic_1', redirectUri: CLAUDE, codeVerifier: VERIFIER, resource: null }, T0 + 1)
  if (!r.ok) throw new Error('setup')
  return r.tokens.access_token
}

async function setup(over: { chatOn?: boolean; consent?: string[] } = {}) {
  const db = createFakeDb(
    {
      users: [
        { id: USER, org_id: ORG, active: true, role: 'admin', email: 'u@a.test' },
        { id: 'user-2', org_id: ORG, active: true, role: 'admin', email: 'v@a.test' },
      ],
      ai_oauth_clients: [{ client_id: 'aic_1', client_name: 'Claude', redirect_uris: [CLAUDE], kind: 'dcr', last_seen_at: new Date(T0).toISOString() }],
    },
    { idFactory: () => randomUUID() }
  )
  const token = await connect(db, USER, over.consent)
  const deps = {
    admin: db.client as never,
    fence: async () => ({ kind: 'org', orgId: ORG, source: 'host' }) as never,
    featureOn: async () => true,
    writesOn: async () => true,
    rate: async () => ({ ok: true as const }),
    chatOn: async () => over.chatOn ?? true,
    now: T0 + 1000,
  }
  return { db, token, deps }
}

const caps = (elicitation: unknown | undefined) => ({ 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': elicitation === undefined ? {} : { elicitation } })
const req = (token: string, body: unknown) => new Request(`${ORIGIN}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', host: 'acme.crm.test', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
let rid = 1
const callTool = (name: string, args: unknown, extra: Record<string, unknown> = {}, meta: unknown = caps({ form: {} })) => ({ jsonrpc: '2.0', id: rid++, method: 'tools/call', params: { name, arguments: args, ...(meta ? { _meta: meta } : {}), ...extra } })
const post = async (s: Awaited<ReturnType<typeof setup>>, body: unknown, token = s.token) => (await (await handleMcpPost(req(token, body), s.deps)).json()) as { result?: Record<string, unknown>; error?: { code: number } }
const text = (r: Record<string, unknown> | undefined) => ((r?.content as Array<{ text: string }> | undefined)?.[0]?.text ?? '') as string
const accept = (decision: string) => ({ approve: { action: 'accept', content: { decision } } })

beforeEach(() => {
  applied.length = 0
  resetPublicEstimateRateLimitForTests()
})

describe('2026-07-28 basics', () => {
  it('server/discover lists 2026-07-28 and the older versions; results carry resultType', async () => {
    const s = await setup()
    const r = await post(s, { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: caps(undefined) } })
    expect(r.result).toMatchObject({ resultType: 'complete', supportedVersions: expect.arrayContaining([MODERN, '2025-06-18']) })
    const list = await post(s, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: caps(undefined) } })
    expect(list.result).toMatchObject({ resultType: 'complete', cacheScope: 'private' })
  })
  it('an unknown version is refused with UnsupportedProtocolVersion; an old client (no _meta) is answered as before', async () => {
    const s = await setup()
    const bad = await post(s, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } } })
    expect(bad.error?.code).toBe(-32022)
    const old = await post(s, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    expect(old.result).not.toHaveProperty('resultType')
  })
})

describe('approve in chat', () => {
  it('a low-risk change asks the person with a form; Approve saves it ONCE through the engine, recorded as approved in chat', async () => {
    const s = await setup()
    const first = await post(s, callTool('add_note', { text: 'Gate code changed' }))
    expect(first.result?.resultType).toBe('input_required')
    const ask = (first.result?.inputRequests as Record<string, { method: string; params: { mode: string; message: string; requestedSchema: { required: string[] } } }>).approve
    expect(ask.method).toBe('elicitation/create')
    expect(ask.params.mode).toBe('form')
    expect(ask.params.message).toContain('Gate code changed')
    expect(ask.params.requestedSchema.required).toEqual(['decision'])
    expect(applied).toEqual([])
    const row = (s.db.tables.ai_changes ?? [])[0]
    expect(row.status).toBe('pending')

    const state = first.result?.requestState
    const second = await post(s, callTool('add_note', { text: 'Gate code changed' }, { requestState: state, inputResponses: accept('approve') }))
    expect(text(second.result)).toContain('saved_the_person_approved_in_chat')
    expect(applied).toEqual(['add_note:Gate code changed'])
    expect(row.status).toBe('applied')
    expect((row.result as Record<string, unknown>).approved_via).toBe('chat')
    expect((s.db.tables.ai_audit_log ?? []).some((a) => a.tool === 'change.add_note' && a.detail === `${row.id}:chat`)).toBe(true)

    // The app sends the same answer twice (retry / double tap): applied once, the first result again.
    const third = await post(s, callTool('add_note', { text: 'Gate code changed' }, { requestState: state, inputResponses: accept('approve') }))
    expect(text(third.result)).toContain('already_saved')
    expect(applied).toHaveLength(1)
  })
  it('Decline (button or choice) saves nothing and closes the change', async () => {
    for (const responses of [{ approve: { action: 'decline' } }, accept('decline')]) {
      const s = await setup()
      const first = await post(s, callTool('add_note', { text: 'x' }))
      const r = await post(s, callTool('add_note', { text: 'x' }, { requestState: first.result?.requestState, inputResponses: responses }))
      expect(text(r.result)).toContain('declined_by_the_person')
      expect(applied).toEqual([])
      expect((s.db.tables.ai_changes ?? [])[0].status).toBe('declined')
    }
  })
  it('dismissed (cancel) or no answer: nothing saved, still pending, the review link is handed back', async () => {
    for (const responses of [{ approve: { action: 'cancel' } }, {}, undefined, { approve: { action: 'accept', content: {} } }]) {
      const s = await setup()
      const first = await post(s, callTool('add_note', { text: 'x' }))
      const r = await post(s, callTool('add_note', { text: 'x' }, { requestState: first.result?.requestState, ...(responses ? { inputResponses: responses } : {}) }))
      expect(text(r.result)).toContain('/ai-changes/')
      expect(applied).toEqual([])
      expect((s.db.tables.ai_changes ?? [])[0].status).toBe('pending')
    }
  })
  it('an app without form support (or an older protocol) gets the review link, as before', async () => {
    for (const meta of [caps(undefined), caps({ url: {} }), null]) {
      const s = await setup()
      const r = await post(s, callTool('add_note', { text: 'x' }, {}, meta))
      expect(r.result?.resultType).not.toBe('input_required')
      expect(text(r.result)).toContain('review_link')
    }
    // `elicitation: {}` means form (spec backwards compatibility).
    const s = await setup()
    expect((await post(s, callTool('add_note', { text: 'x' }, {}, caps({})))).result?.resultType).toBe('input_required')
  })
  it('prices, invoices and everything else off the list: never a form, whatever is switched on or consented to', async () => {
    const s = await setup({ consent: ['chat_approve:add_price_book_item', 'chat_approve:draft_invoice', ...chatConsentScopes()] })
    for (const name of ['draft_invoice', 'add_price_book_item']) {
      const r = await post(s, callTool(name, { text: 'x' }))
      expect(r.result?.resultType).not.toBe('input_required')
      expect(text(r.result)).toContain('review_link')
    }
  })
  it('company switch off (the default): the link; and an answer after it is turned off saves nothing', async () => {
    const off = await setup({ chatOn: false })
    expect((await post(off, callTool('add_note', { text: 'x' }))).result?.resultType).not.toBe('input_required')
    const s = await setup()
    const first = await post(s, callTool('add_note', { text: 'x' }))
    s.deps.chatOn = async () => false
    const r = await post(s, callTool('add_note', { text: 'x' }, { requestState: first.result?.requestState, inputResponses: accept('approve') }))
    expect(text(r.result)).toContain('/ai-changes/')
    expect(applied).toEqual([])
    const org = (v: unknown) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => v }) }) }) }) as never
    expect(await loadChatApproveOn(org({ data: { chat: true }, error: null }), ORG)).toBe(true)
    for (const v of [{ data: { chat: null }, error: null }, { data: { chat: 'true' }, error: null }, { data: null, error: null }, { data: { chat: true }, error: { message: 'x' } }]) expect(await loadChatApproveOn(org(v), ORG)).toBe(false)
  })
  it('a connection made before this (no chat consent), or consented to another tool, gets the link', async () => {
    for (const consent of [[], ['chat_approve:log_contact']]) {
      const s = await setup({ consent })
      const r = await post(s, callTool('add_note', { text: 'x' }))
      expect(r.result?.resultType).not.toBe('input_required')
      expect(text(r.result)).toContain('review_link')
    }
  })
  it('a change that does not fit in the form is never cut short: the link instead (M8)', async () => {
    const s = await setup()
    const r = await post(s, callTool('add_note', { text: 'long '.repeat(900) }))
    expect(r.result?.resultType).not.toBe('input_required')
    expect(text(r.result)).toContain('review_link')
  })
})

describe('the model can never approve', () => {
  it('answer fields inside the tool ARGUMENTS are refused by the strict schema; nothing saved', async () => {
    const s = await setup()
    const first = await post(s, callTool('add_note', { text: 'x' }))
    const r = await post(s, callTool('add_note', { text: 'x', requestState: first.result?.requestState, inputResponses: accept('approve') }))
    expect(r.error?.code).toBe(-32602)
    expect(applied).toEqual([])
  })
  it('a forged, altered or unsigned state is refused; nothing saved', async () => {
    const s = await setup()
    const first = await post(s, callTool('add_note', { text: 'x' }))
    const state = String(first.result?.requestState)
    const [b64, sig] = state.split('.')
    const altered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b64, 'base64url').toString()), e: T0 + 10 ** 9 })).toString('base64url') + '.' + sig
    for (const bad of ['garbage', altered, b64, `${b64}.AAAA`, 42]) {
      const r = await post(s, callTool('add_note', { text: 'x' }, { requestState: bad, inputResponses: accept('approve') }))
      expect(text(r.result)).toMatch(/could not be checked/)
    }
    expect(applied).toEqual([])
  })
  it('the state is bound to its arguments, tool, person and connection, and expires', async () => {
    const s = await setup()
    const first = await post(s, callTool('add_note', { text: 'x' }))
    const state = first.result?.requestState
    // Different arguments, different tool.
    expect(text((await post(s, callTool('add_note', { text: 'y' }, { requestState: state, inputResponses: accept('approve') }))).result)).toMatch(/could not be checked/)
    expect(text((await post(s, callTool('create_lead', { text: 'x' }, { requestState: state, inputResponses: accept('approve') }))).result)).toMatch(/could not be checked/)
    // Another person's connection in the same company.
    const other = await connect(s.db, 'user-2')
    expect(text((await post(s, callTool('add_note', { text: 'x' }, { requestState: state, inputResponses: accept('approve') }), other)).result)).toMatch(/could not be checked/)
    // Too late.
    const late = { ...s, deps: { ...s.deps, now: T0 + 11 * 60 * 1000 } }
    expect(text((await post(late, callTool('add_note', { text: 'x' }, { requestState: state, inputResponses: accept('approve') }))).result)).toMatch(/could not be checked/)
    expect(applied).toEqual([])
  })
  it('inputResponses without our state are ignored: the call only prepares a new pending change', async () => {
    const s = await setup()
    const r = await post(s, callTool('add_note', { text: 'x' }, { inputResponses: accept('approve') }))
    expect(r.result?.resultType).toBe('input_required')
    expect(applied).toEqual([])
  })
})
