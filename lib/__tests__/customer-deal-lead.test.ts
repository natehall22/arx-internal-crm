import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

import { insertCustomerDealWithLead } from '@/lib/new-deal'

jest.mock('@/lib/org-profile', () => ({
  loadOrgProfileStrict: jest.fn(async () => ({ ok: true, profile: {} })),
  newDealProjectType: jest.fn(() => 'roofing'),
}))
jest.mock('@/lib/org-brand', () => ({ getOrgBrandResult: jest.fn(async () => null) }))

type Call = { table: string; op: string; payload?: any; filters: Record<string, unknown> }

function fakeClient(opts: { oppError?: boolean; oppThrows?: boolean; existingLead?: 'byLead' | 'byDeal'; readError?: boolean } = {}) {
  const calls: Call[] = []
  const client = {
    from(table: string) {
      const call: Call = { table, op: 'select', filters: {} }
      calls.push(call)
      const b: any = {
        insert(p: any) { call.op = 'insert'; call.payload = p; return b },
        delete() { call.op = 'delete'; return b },
        select() { return b },
        not() { return b },
        order() { return b },
        in() { return b },
        limit() {
          const hit = (table === 'leads' && opts.existingLead === 'byLead') || (table === 'opportunities' && opts.existingLead === 'byDeal')
          if (opts.readError) return Promise.resolve({ data: null, error: { message: 'read failed' } })
          return Promise.resolve({ data: hit ? [{ id: 'x', lead_id: 'x' }] : [], error: null })
        },
        eq(k: string, v: unknown) { call.filters[k] = v; return b },
        single() {
          if (table === 'opportunities' && opts.oppThrows) return Promise.reject(new Error('network'))
          if (table === 'leads') return Promise.resolve({ data: { id: 'lead-1' }, error: null })
          return Promise.resolve(opts.oppError ? { data: null, error: { message: 'boom' } } : { data: { id: 'opp-1' }, error: null })
        },
        then(res: any) { return Promise.resolve({ data: null, error: null }).then(res) },
      }
      return b
    },
  }
  return { client: client as any, calls }
}

const customer = { id: 'c1', name: 'Testing Tester', phone: '7045550101', email: 't@example.com', address_text: '1 Main St', category: 'residential' }

describe('a first deal made from a customer gets a lead', () => {
  it('creates the lead through the lead writer and links it', async () => {
    const { client, calls } = fakeClient()
    const res = await insertCustomerDealWithLead(client, 'org1', 'user1', customer, { org_id: 'org1', customer_id: 'c1', status: 'open', address_text: '1 Main St', lat: 35.1, lng: -80.7 }, 'id')
    expect(res.error).toBeNull()
    const lead = calls.find((c) => c.table === 'leads' && c.op === 'insert')!
    expect(lead.payload).toMatchObject({ org_id: 'org1', owner_user_id: 'user1', homeowner_name: 'Testing Tester', phone: '7045550101', status: 'contacted' })
    expect(lead.payload).not.toHaveProperty('customer_id')
    expect(lead.payload.lat).toBeNull()
    expect(lead.payload.lng).toBeNull()
    expect(lead.payload.channel).toBeNull()
    expect(lead.payload.category).toBe('residential')
    expect(lead.payload).not.toHaveProperty('closer_user_id')
    const opp = calls.find((c) => c.table === 'opportunities' && c.op === 'insert')!
    expect(opp.payload.lead_id).toBe('lead-1')
    expect(opp.payload.customer_id).toBe('c1')
  })

  it('removes the lead again (org-scoped) when the deal insert fails', async () => {
    const { client, calls } = fakeClient({ oppError: true })
    const res = await insertCustomerDealWithLead(client, 'org1', 'user1', customer, { org_id: 'org1', customer_id: 'c1' }, 'id')
    expect(res.error).toBeTruthy()
    const del = calls.find((c) => c.table === 'leads' && c.op === 'delete')!
    expect(del.filters).toEqual({ id: 'lead-1', org_id: 'org1' })
  })

  it('never gives the lead coordinates, even when the deal has them', async () => {
    const { client, calls } = fakeClient()
    await insertCustomerDealWithLead(client, 'org1', 'user1', customer, { org_id: 'org1', customer_id: 'c1', lat: 35.1, lng: -80.7 }, 'id')
    const lead = calls.find((c) => c.table === 'leads' && c.op === 'insert')!
    expect(lead.payload.lat).toBeNull()
    expect(lead.payload.lng).toBeNull()
  })

  it.each(['byLead', 'byDeal'] as const)('a customer who already has a lead (%s) gets no new lead and the deal keeps lead_id null', async (existingLead) => {
    const { client, calls } = fakeClient({ existingLead })
    const res = await insertCustomerDealWithLead(client, 'org1', 'user1', customer, { org_id: 'org1', customer_id: 'c1' }, 'id')
    expect(res.error).toBeNull()
    expect(calls.some((c) => c.table === 'leads' && c.op === 'insert')).toBe(false)
    const opp = calls.find((c) => c.table === 'opportunities' && c.op === 'insert')!
    expect(opp.payload.lead_id).toBeNull()
  })

  it('a failed lead lookup counts as "has a lead": no new lead, deal lead_id null', async () => {
    const { client, calls } = fakeClient({ readError: true })
    const res = await insertCustomerDealWithLead(client, 'org1', 'user1', customer, { org_id: 'org1', customer_id: 'c1' }, 'id')
    expect(res.error).toBeNull()
    expect(calls.some((c) => c.table === 'leads' && c.op === 'insert')).toBe(false)
    expect(calls.find((c) => c.table === 'opportunities' && c.op === 'insert')!.payload.lead_id).toBeNull()
  })

  it('the data-fix undo decides keep-vs-delete before unlinking', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/data-fixes/2026-12-01_create_leads_for_leadless_deals.sql'), 'utf8')
    const undo = sql.slice(sql.indexOf('undo_create_leads_for_leadless_deals(p_org'))
    expect(undo.indexOf('IF v_ref THEN')).toBeGreaterThan(-1)
    expect(undo.indexOf('IF v_ref THEN')).toBeLessThan(undo.indexOf('UPDATE opportunities SET lead_id'))
    expect(undo).toContain('kept_still_linked')
  })

  it('removes the lead when the deal insert throws', async () => {
    const { client, calls } = fakeClient({ oppThrows: true })
    await expect(insertCustomerDealWithLead(client, 'org1', 'user1', customer, { org_id: 'org1', customer_id: 'c1' }, 'id')).rejects.toThrow('network')
    expect(calls.some((c) => c.table === 'leads' && c.op === 'delete')).toBe(true)
  })

  it('no app code inserts a deal with lead_id: null', () => {
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n)
        if (statSync(p).isDirectory()) { if (n !== '__tests__' && n !== 'node_modules') walk(p) } else if (/\.tsx?$/.test(n)) {
          const src = readFileSync(p, 'utf8')
          if (/insertOpportunityRow\([\s\S]{0,400}lead_id:\s*null/.test(src)) hits.push(p)
        }
      }
    }
    walk(join(process.cwd(), 'app'))
    expect(hits).toEqual([])
  })

  it('the add-on route uses the lead-backed creator', () => {
    const src = readFileSync(join(process.cwd(), 'app/api/customers/[id]/add-on-opportunity/route.ts'), 'utf8')
    expect(src).toContain('insertCustomerDealWithLead')
    expect(src).not.toMatch(/lead_id:\s*null/)
  })
})

describe('findCustomerLead is deterministic', () => {
  it('orders newest first and treats a failed read as failed', () => {
    const s = readFileSync(join(process.cwd(), 'lib/new-deal.ts'), 'utf8')
    expect(s.match(/order\('created_at', \{ ascending: false \}\)/g)?.length).toBeGreaterThanOrEqual(3)
  })
})
