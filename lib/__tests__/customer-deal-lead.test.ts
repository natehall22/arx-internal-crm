import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

import { insertCustomerDealWithLead } from '@/lib/new-deal'

jest.mock('@/lib/org-profile', () => ({
  loadOrgProfileStrict: jest.fn(async () => ({ ok: true, profile: {} })),
  newDealProjectType: jest.fn(() => 'roofing'),
}))
jest.mock('@/lib/org-brand', () => ({ getOrgBrandResult: jest.fn(async () => null) }))

type Call = { table: string; op: string; payload?: any; filters: Record<string, unknown> }

function fakeClient(opts: { oppError?: boolean } = {}) {
  const calls: Call[] = []
  const client = {
    from(table: string) {
      const call: Call = { table, op: 'select', filters: {} }
      calls.push(call)
      const b: any = {
        insert(p: any) { call.op = 'insert'; call.payload = p; return b },
        delete() { call.op = 'delete'; return b },
        select() { return b },
        eq(k: string, v: unknown) { call.filters[k] = v; return b },
        single() {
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

const customer = { id: 'c1', name: 'Testing Tester', phone: '7045550101', email: 't@example.com', address_text: '1 Main St' }

describe('a deal made from a customer always has a lead', () => {
  it('creates the lead through the lead writer and links it', async () => {
    const { client, calls } = fakeClient()
    const res = await insertCustomerDealWithLead(client, 'org1', 'user1', customer, { org_id: 'org1', customer_id: 'c1', status: 'open', address_text: '1 Main St' }, 'id')
    expect(res.error).toBeNull()
    const lead = calls.find((c) => c.table === 'leads' && c.op === 'insert')!
    expect(lead.payload).toMatchObject({ org_id: 'org1', owner_user_id: 'user1', homeowner_name: 'Testing Tester', phone: '7045550101', status: 'contacted' })
    expect(lead.payload).not.toHaveProperty('customer_id')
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
