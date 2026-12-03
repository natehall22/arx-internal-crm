import { readFileSync } from 'fs'
import { join } from 'path'

import { ensureDealLead, releaseDealLead } from '@/lib/deal-lead'

type Call = { table: string; op: string; args: unknown[] }
type Opts = {
  linkRows?: number
  /** opportunities.select(lead_id) of THIS deal (single) */
  dealLead?: string | null
  customerLead?: string | null
  appts?: number
  deleteError?: boolean
  lookupFails?: boolean
}

function fakeAdmin(o: Opts) {
  const calls: Call[] = []
  const chain = (result: unknown, table: string, op: string) => {
    const c: any = new Proxy({}, {
      get: (_t, prop: string) => {
        if (prop === 'then') return (res: (v: unknown) => unknown) => res(result)
        return (...args: unknown[]) => { calls.push({ table, op: `${op}.${prop}`, args }); return c }
      },
    })
    return c
  }
  const admin: any = {
    from: (table: string) => ({
      insert: (row: unknown) => { calls.push({ table, op: 'insert', args: [row] }); return chain({ data: { id: 'new-lead' }, error: null }, table, 'insert') },
      update: (row: unknown) => { calls.push({ table, op: 'update', args: [row] }); return chain({ data: Array.from({ length: o.linkRows ?? 1 }, () => ({ id: 'd1' })), error: null }, table, 'update') },
      delete: () => { calls.push({ table, op: 'delete', args: [] }); return chain({ error: o.deleteError ? { message: 'fk' } : null }, table, 'delete') },
      select: (cols: string) => {
        if (table === 'leads') return chain({ data: o.customerLead ? [{ id: o.customerLead }] : [], error: o.lookupFails ? { message: 'x' } : null }, table, 'select')
        if (table === 'scheduled_appointments') return chain({ data: Array.from({ length: o.appts ?? 0 }, () => ({ id: 'a' })), error: null }, table, 'select')
        // opportunities: the customer-deal lookup returns a list, the single-deal read returns an object
        return {
          eq: () => chain({ data: o.dealLead != null || cols === 'lead_id' ? { lead_id: o.dealLead ?? null } : [], error: null }, table, 'select'),
        } as never
      },
    }),
  }
  return { admin, calls }
}

const deal = { id: 'd1', lead_id: null, customer_id: 'c1', address_text: '1 Main St' }
const cust = { name: 'Melony', phone: '555', email: null, address_text: null }

describe('ensureDealLead', () => {
  it('keeps the lead a deal already has and writes nothing', async () => {
    const { admin, calls } = fakeAdmin({})
    expect(await ensureDealLead(admin, 'o1', 'u1', { ...deal, lead_id: 'L1' }, cust)).toEqual({ ok: true, leadId: 'L1', created: false })
    expect(calls).toHaveLength(0)
  })
  it('NEVER makes a second lead for a customer who already has one: books on that lead', async () => {
    const { admin, calls } = fakeAdmin({ customerLead: 'OLD' })
    expect(await ensureDealLead(admin, 'o1', 'u1', deal, cust)).toEqual({ ok: true, leadId: 'OLD', created: false })
    expect(calls.some((c) => c.op === 'insert')).toBe(false)
  })
  it('a failed lookup is treated as "has a lead": nothing is made', async () => {
    const { admin, calls } = fakeAdmin({ lookupFails: true })
    const r = await ensureDealLead(admin, 'o1', 'u1', deal, cust)
    expect(r.ok).toBe(false)
    expect(calls.some((c) => c.op === 'insert')).toBe(false)
  })
  it('a customer with no lead gets one, written like a first deal, and linked', async () => {
    const { admin, calls } = fakeAdmin({})
    expect(await ensureDealLead(admin, 'o1', 'u1', deal, cust)).toEqual({ ok: true, leadId: 'new-lead', created: true })
    const ins = calls.find((c) => c.op === 'insert')!.args[0] as Record<string, unknown>
    expect(ins).toMatchObject({ org_id: 'o1', homeowner_name: 'Melony', address_text: '1 Main St', status: 'contacted', source: 'other' })
  })
  it('an empty deal address falls back to the customer address', async () => {
    const { admin, calls } = fakeAdmin({})
    await ensureDealLead(admin, 'o1', 'u1', { ...deal, address_text: '' }, { ...cust, address_text: '9 Oak Ave' })
    expect((calls.find((c) => c.op === 'insert')!.args[0] as Record<string, unknown>).address_text).toBe('9 Oak Ave')
  })
  it('a lost race drops its own lead and uses the winner', async () => {
    const { admin, calls } = fakeAdmin({ linkRows: 0, dealLead: 'WIN' })
    expect(await ensureDealLead(admin, 'o1', 'u1', deal, cust)).toEqual({ ok: true, leadId: 'WIN', created: false })
    expect(calls.some((c) => c.table === 'leads' && c.op === 'delete')).toBe(true)
  })
})

describe('releaseDealLead', () => {
  it('deletes the lead first, then unlinks', async () => {
    const { admin, calls } = fakeAdmin({ dealLead: 'new-lead' })
    expect(await releaseDealLead(admin, 'o1', 'd1', 'new-lead')).toBe(true)
    const ops = calls.map((c) => `${c.table}.${c.op.split('.')[0]}`)
    expect(ops.indexOf('leads.delete')).toBeGreaterThanOrEqual(0)
    expect(ops.indexOf('leads.delete')).toBeLessThan(ops.indexOf('opportunities.update'))
  })
  it('a failed delete unlinks nothing', async () => {
    const { admin, calls } = fakeAdmin({ dealLead: 'new-lead', deleteError: true })
    expect(await releaseDealLead(admin, 'o1', 'd1', 'new-lead')).toBe(false)
    expect(calls.some((c) => c.table === 'opportunities' && c.op.startsWith('update'))).toBe(false)
  })
  it('skips when the deal now holds a lead this request did not make (two-tab race)', async () => {
    const { admin, calls } = fakeAdmin({ dealLead: 'OTHER' })
    expect(await releaseDealLead(admin, 'o1', 'd1', 'new-lead')).toBe(false)
    expect(calls.some((c) => c.op.startsWith('delete'))).toBe(false)
  })
  it('leaves it alone when an appointment hangs on it', async () => {
    const { admin, calls } = fakeAdmin({ dealLead: 'new-lead', appts: 1 })
    expect(await releaseDealLead(admin, 'o1', 'd1', 'new-lead')).toBe(false)
    expect(calls.some((c) => c.op.startsWith('delete'))).toBe(false)
  })
})

describe('one lead-making helper', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  it('deal-lead and insertCustomerDealWithLead both go through createDealLead; no copied lead mapping', () => {
    expect(read('lib/deal-lead.ts')).toContain('createDealLead')
    expect(read('lib/deal-lead.ts')).not.toContain('createLeadRecord')
    const nd = read('lib/new-deal.ts')
    expect(nd.match(/createLeadRecord\(/g)?.length).toBe(1)
    expect(nd).toMatch(/insertCustomerDealWithLead[\s\S]*createDealLead\(/)
  })
  it('the route and pages: roofing wording kept, the deal id is passed through', () => {
    const view = read('app/opportunities/[id]/OpportunityView.tsx')
    expect(view).toContain("'Run the inspection and submit your results below.'")
    expect(view).toContain("'Submit Inspection'")
    expect(view).not.toContain('bookFromLead')
    expect(read('components/customer-file/SalesTab.tsx')).not.toContain('bookFromLead')
    const route = read('app/api/opportunities/[id]/schedule-inspection/route.ts')
    expect(route).toContain('opportunity_id: deal.id')
    expect(route).not.toContain("update({ opportunity_id")
    expect(route).toContain('active !== false')
  })
})
