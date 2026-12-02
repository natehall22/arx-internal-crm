/** @jest-environment node */
/**
 * The routes moved onto the AI door keep their response shapes (provider mocked):
 *  - /api/ai: only notes_summary + job_packet_summary; the server loads the job itself (browser context ignored);
 *    the other company's job is "not found"; field roles are refused; `{ result: <JSON string> }` as before.
 *  - /api/ai/chat: the navigation-guide fallback still answers when the model is unavailable; company switch off = 403.
 *  - /api/ai/extract-exterior-measure: `{ estimates, photoCount, stitched, scaleApplied }`.
 *  - /api/ai/generate-estimate: byte-identical to the pre-door route for the same model answer (golden), and an AI
 *    refusal still produces the price-book draft.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG_A = 'aaaaaaaa-0000-4000-8000-0000000000aa'
const ORG_B = 'bbbbbbbb-0000-4000-8000-0000000000bb'
const JOB_A = 'a0000000-0000-4000-8000-00000000000a'
const JOB_B = 'b0000000-0000-4000-8000-00000000000b'

const s = {
  profile: { id: 'u1', org_id: ORG_A, role: 'operations' } as Record<string, unknown>,
  featureOn: true,
  aiEnabled: true,
  jobBoard: true,
  providerText: '{"summary":"Roof is scheduled; waiting on the permit."}',
  providerUp: true,
  prompts: [] as string[],
  capReached: false,
  pricingBarred: false,
}
let db: ReturnType<typeof createFakeDb>

function seed(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  let n = 0
  db = createFakeDb(
    {
      user_settings: [{ user_id: 'u1', ai_enabled: true }],
      production_jobs: [
        { id: JOB_A, org_id: ORG_A, job_type: 'roofing', materials_notes: 'Gate code on file', project_id: null },
        { id: JOB_B, org_id: ORG_B, job_type: 'roofing', materials_notes: 'B secret', project_id: null },
      ],
      ...extra,
    },
    {
      idFactory: () => `id-${++n}`,
      rpc: {
        ai_spend_reserve: () => (s.capReached ? { ok: false, used_microusd: 1 } : { ok: true, reservation_id: 'res-1' }),
        ai_spend_settle: () => ({ ok: true }),
      },
    }
  )
  db.tables.user_settings[0].ai_enabled = s.aiEnabled
}

jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: s.profile.id }, profile: s.profile }) }))
jest.mock('@/lib/supabase/request-client', () => ({ getRequestAccessToken: () => 'tok', createRequestScopedClient: () => db.client }))
jest.mock('@/lib/org-features-server', () => ({
  isOrgFeatureOn: async (_o: string, f: string) => (f === 'aiTasks' ? s.featureOn : true),
  orgFeatureOffResponse: async () => null,
}))
jest.mock('@/lib/demo-org', () => ({ demoStatusOf: async () => 'not_demo' }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: async () => ({ canJobBoard: s.jobBoard }) }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => s.pricingBarred }))
jest.mock('@/lib/effective-permissions', () => ({
  resolveEffectivePermissionNames: async () => ({ fullAccess: true, permissionNames: new Set<string>(), denied: new Set<string>() }),
  resolveIsFieldRole: async (_a: unknown, p: { role: string }) => p.role === 'setter',
}))
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: async () => false, dealHiddenFrom: async () => false }))
jest.mock('@/lib/org-brand', () => ({ getOrgBrand: async () => ({ name: 'Acme Roofing' }) }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: async () => ({ id: 'roofing' }), dealTypeLabel: () => 'Deal' }))
jest.mock('@/lib/job-sold-scope', () => ({
  buildJobSoldScope: async () => ({ proposal_id: null, line_items: [{ name: 'Architectural shingles', quantity: 30, unit: 'square', unit_price: 999 }] }),
}))
jest.mock('@/lib/threads/job-notes', () => ({
  loadJobNotes: async (_a: unknown, org: string, jobId: string) =>
    org === ORG_A && jobId === JOB_A
      ? [
          { id: 'n4', note: 'Margin is 42 percent', created_at: '2026-12-01T11:00:00Z', author_name: 'Owner', restricted_pricing: true },
          { id: 'n3', note: 'Permit filed', created_at: '2026-12-01T10:00:00Z', author_name: 'Sam' },
          { id: 'n2', note: 'Customer wants Monday', created_at: '2026-11-30T10:00:00Z', author_name: 'Ana' },
        ]
      : [],
}))
jest.mock('@/lib/stitch-elevation-photos', () => ({ stitchElevationPhotos: async () => 'BASE64' }))
jest.mock('@/lib/ai/providers', () => ({
  getAiProvider: () => ({
    configured: () => true,
    complete: async (req: { messages: Array<{ content: unknown }> }) => {
      s.prompts.push(JSON.stringify(req.messages))
      if (!s.providerUp) throw new Error('down')
      return { text: s.providerText, usage: { inputTokens: 500, outputTokens: 40 } }
    },
    stream: async () => {
      throw new Error('down')
    },
  }),
}))

import { POST as aiPost } from '@/app/api/ai/route'
import { POST as chatPost } from '@/app/api/ai/chat/route'
import { POST as exteriorPost } from '@/app/api/ai/extract-exterior-measure/route'
import { POST as estimatePost } from '@/app/api/ai/generate-estimate/route'

const req = (url: string, body: unknown) => new Request(`http://x${url}`, { method: 'POST', body: JSON.stringify(body) })

beforeEach(() => {
  Object.assign(s, { pricingBarred: false, capReached: false, profile: { id: 'u1', org_id: ORG_A, role: 'operations' }, featureOn: true, aiEnabled: true, jobBoard: true, providerUp: true, prompts: [], providerText: '{"summary":"Roof is scheduled; waiting on the permit."}' })
  process.env.OPENAI_API_KEY = 'test'
  seed()
})

describe('/api/ai', () => {
  it('notes_summary: the server reads the notes; browser context is ignored; { result } as before', async () => {
    const res = await aiPost(req('/api/ai', { action: 'notes_summary', jobId: JOB_A, context: { notes: [{ text: 'INJECTED FROM BROWSER' }] } }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ result: JSON.stringify({ summary: 'Roof is scheduled; waiting on the permit.' }) })
    expect(s.prompts[0]).toContain('Permit filed')
    expect(s.prompts[0]).not.toContain('INJECTED FROM BROWSER')
    // audited through the one writer, with the records read and no text
    const audit = db.tables.ai_audit_log ?? []
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ org_id: ORG_A, tool: 'ai:notes_summary', result: 'ok', task: 'notes_summary', model: 'gpt-4o' })
    expect(audit[0].record_ids).toEqual([JOB_A, 'n2', 'n3', 'n4'])
    expect(JSON.stringify(audit[0])).not.toContain('Permit filed')
  })

  it('price-flagged notes are never sent for someone barred from sales docs', async () => {
    s.pricingBarred = true
    await aiPost(req('/api/ai', { action: 'notes_summary', jobId: JOB_A }))
    expect(s.prompts[0]).toContain('Permit filed')
    expect(s.prompts[0]).not.toContain('Margin is 42')
  })

  it('job_packet_summary: names and quantities only, never prices, never price-flagged notes', async () => {
    s.providerText = '{"bullets":["Bring 30 squares"]}'
    const res = await aiPost(req('/api/ai', { action: 'job_packet_summary', jobId: JOB_A }))
    expect(await res.json()).toEqual({ result: JSON.stringify({ bullets: ['Bring 30 squares'] }) })
    expect(s.prompts[0]).toContain('Architectural shingles')
    expect(s.prompts[0]).not.toContain('999')
    expect(s.prompts[0]).not.toContain('Margin is 42')
  })

  it('another company’s job is not found and nothing is sent to the AI', async () => {
    const res = await aiPost(req('/api/ai', { action: 'notes_summary', jobId: JOB_B }))
    expect(res.status).toBe(404)
    expect(s.prompts).toHaveLength(0)
  })

  it('field roles (no job board) are refused', async () => {
    s.jobBoard = false
    expect((await aiPost(req('/api/ai', { action: 'notes_summary', jobId: JOB_A }))).status).toBe(403)
    expect(s.prompts).toHaveLength(0)
  })

  it('the four deleted actions and a bad job id are 400', async () => {
    for (const action of ['job_profit_risk', 'collection_followup_email', 'change_order_draft', 'chat']) {
      expect((await aiPost(req('/api/ai', { action, jobId: JOB_A }))).status).toBe(400)
    }
    expect((await aiPost(req('/api/ai', { action: 'notes_summary', jobId: 'not-a-uuid' }))).status).toBe(400)
  })

  it('company switch off / person switch off → 403', async () => {
    s.featureOn = false
    expect((await aiPost(req('/api/ai', { action: 'notes_summary', jobId: JOB_A }))).status).toBe(403)
    s.featureOn = true
    s.aiEnabled = false
    seed()
    expect((await aiPost(req('/api/ai', { action: 'notes_summary', jobId: JOB_A }))).status).toBe(403)
  })
})

describe('/api/ai/chat', () => {
  it('model unavailable → the navigation guide answers (JSON, as before)', async () => {
    const res = await chatPost(req('/api/ai/chat', { message: 'where do I enter labor cost?' }) as never)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { response: string }
    expect(typeof body.response).toBe('string')
    expect(body.response.length).toBeGreaterThan(10)
  })
  it('a setter is refused the assistant even with their AI setting on (owner decision), and gets no Settings tab', async () => {
    s.profile = { id: 'u1', org_id: ORG_A, role: 'setter' }
    const res = await chatPost(req('/api/ai/chat', { message: 'hi' }) as never)
    expect(res.status).toBe(403)
    expect(s.prompts).toHaveLength(0)
    const { aiAssistantAvailable } = await import('@/lib/ai/chat-access')
    expect(await aiAssistantAvailable({ role: 'setter', org_id: ORG_A })).toBe(false)
    expect(await aiAssistantAvailable({ role: 'operations', org_id: ORG_A })).toBe(true)
  })
  it('company switch off → 403, the person’s switch off → 403 needsEnable', async () => {
    s.featureOn = false
    expect((await chatPost(req('/api/ai/chat', { message: 'hi' }) as never)).status).toBe(403)
    s.featureOn = true
    s.aiEnabled = false
    seed()
    const res = await chatPost(req('/api/ai/chat', { message: 'hi' }) as never)
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ needsEnable: true })
  })
})

describe('/api/ai/extract-exterior-measure', () => {
  it('same response shape; the model answer passes the schema; photos are loaded only after the gates', async () => {
    seed({
      job_measure_reports: [{ id: 'r1', org_id: ORG_A }],
      job_measure_photos: [{ id: 'p1', org_id: ORG_A, report_id: 'r1', elevation_id: 'front', storage_path: 'x.jpg', mime_type: 'image/jpeg', sort_order: 1 }],
    })
    ;(db.client as unknown as { storage: unknown }).storage = { from: () => ({ download: async () => ({ data: new Blob(['jpeg']), error: null }) }) }
    s.providerText = 'Here you go: {"wall_width_ft": 40, "openings": []}'
    const res = await exteriorPost(req('/api/ai/extract-exterior-measure', { reportId: 'r1', elevationId: 'front', scaleReferenceLabel: 'door', scaleReferenceFt: 6.8 }) as never)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ estimates: { wall_width_ft: 40, openings: [] }, photoCount: 1, stitched: false, scaleApplied: true })
  })
  it('a report of another company is not found', async () => {
    seed({ job_measure_reports: [{ id: 'r1', org_id: ORG_B }] })
    const res = await exteriorPost(req('/api/ai/extract-exterior-measure', { reportId: 'r1', elevationId: 'front' }) as never)
    expect(res.status).toBe(404)
  })
})

describe('/api/ai/generate-estimate (the roof-measure page calls it; response must not change)', () => {
  const AI_JSON = JSON.stringify({
    matchedLineItems: [
      { pricebook_item_id: 'pb-1', name: 'IKO Cambridge shingles', quantity: 31.36, unit: 'square', unit_price: 120, category: 'roofing' },
      { description: 'underlayment', quantity: 8, unit: 'each' },
      { name: 'Pipe boot', quantity: 3, unit: 'each', unit_price: 25.5, is_labor: false, is_taxable: true, category: 'addons' },
    ],
    aiFlags: ['Check decking', 7],
    scopeSummary: 'Tear off and replace.',
  })
  /** What the pre-door route answered for this exact model reply (captured from origin/main with the OpenAI SDK mocked). Row ids are generated, so they are compared as placeholders. */
  const GOLDEN =
    '{"estimate":{"id":"ID","org_id":"org-1","opportunity_id":"opp-1","subtotal":4599.7,"overhead_pct":15,"overhead_amount":689.96,"total":5289.66,"waste_factor_pct":12,"roof_type":"shingle","scope_text":"Tear off and replace.","ai_flags":["Check decking"],"project_id":"proj-1","status":"draft","ai_draft":true},"line_items":[{"id":"ID","category":"roofing","description":"IKO Cambridge shingles","quantity":31.36,"unit":"square","unit_price":120,"total_price":0,"notes":null},{"id":"ID","category":"roofing","description":"underlayment","quantity":8,"unit":"each","unit_price":95,"total_price":0,"notes":null},{"id":"ID","category":"addons","description":"Pipe boot","quantity":3,"unit":"each","unit_price":25.5,"total_price":0,"notes":null}],"ai_flags":["Check decking"],"scope_summary":"Tear off and replace.","deterministic":{"totalAreaSqft":2800,"totalSquares":28,"squaresWithWaste":31.36,"ridgesLf":40,"valleysLf":20,"flashingLf":12,"stepFlashingLf":12,"wallFlashingLf":0,"bundles":95,"underlaymentRolls":8,"starterRolls":2,"ridgeCapBundles":2}}'
  const body = {
    opportunityId: 'opp-1',
    roofSections: [{ type: 'facet', area_sqft: 1400 }, { type: 'facet', area_sqft: 1400 }, { type: 'ridge', length_ft: 40 }, { type: 'valley', length_ft: 20 }, { type: 'step_flash', length_ft: 12 }],
    config: { roofType: 'shingle', wasteFactor: 12, layers: 1, manufacturer: 'IKO', productLine: 'Cambridge', replaceDecking: 'if_needed' },
  }
  const estimateSeed = {
    opportunities: [{ id: 'opp-1', org_id: 'org-1', address_text: '1 Main St', project_type: 'roof', roof_squares: 28, layers: 1, notes: 'Dog in yard' }],
    pricebook_items: [
      { id: 'pb-1', org_id: 'org-1', active: true, name: 'IKO Cambridge shingles', description: 'Architectural', category: 'roofing', unit: 'square', unit_price: 120, is_labor: false, is_taxable: true },
      { id: 'pb-2', org_id: 'org-1', active: true, name: 'Synthetic underlayment', description: 'IKO roll', category: 'roofing', unit: 'each', unit_price: 95, is_labor: false, is_taxable: true },
    ],
    projects: [{ id: 'proj-1', org_id: 'org-1', address_text: '1 Main St' }],
  }
  const ids = (t: string) => t.replace(/"id":"id-\d+"/g, '"id":"ID"')

  it('byte-identical to the pre-door route for the same model answer', async () => {
    s.profile = { id: 'u1', org_id: 'org-1', role: 'admin' }
    s.providerText = AI_JSON
    seed(estimateSeed)
    const res = await estimatePost(req('/api/ai/generate-estimate', body))
    expect(res.status).toBe(200)
    expect(ids(await res.text())).toBe(GOLDEN)
    // the customer's notes went to the AI inside the fence
    expect(s.prompts[0]).toContain('<untrusted_data>')
    expect(s.prompts[0]).toContain('Dog in yard')
  })

  it('an AI refusal (monthly allowance used up) still saves the price-book draft, and says why', async () => {
    s.profile = { id: 'u1', org_id: 'org-1', role: 'admin' }
    s.capReached = true
    seed(estimateSeed)
    const res = await estimatePost(req('/api/ai/generate-estimate', body))
    expect(res.status).toBe(200)
    const out = (await res.json()) as { line_items: unknown[]; ai_flags: string[]; scope_summary: string }
    expect(out.line_items.length).toBeGreaterThan(0)
    expect(out.scope_summary).toBe('')
    expect(out.ai_flags).toEqual([expect.stringMatching(/allowance is used up/)])
    expect(s.prompts).toHaveLength(0)
  })

  it('company AI switch off: the price-book draft, silently (as with no AI key before)', async () => {
    s.profile = { id: 'u1', org_id: 'org-1', role: 'admin' }
    s.featureOn = false
    seed(estimateSeed)
    const out = (await (await estimatePost(req('/api/ai/generate-estimate', body))).json()) as { ai_flags: string[] }
    expect(out.ai_flags).toEqual([])
    expect(s.prompts).toHaveLength(0)
  })
})
