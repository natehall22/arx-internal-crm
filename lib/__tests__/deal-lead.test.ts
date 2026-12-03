import { ensureDealLead, releaseDealLead } from '@/lib/deal-lead'

type Call = { table: string; op: string; args: unknown[] }

function fakeAdmin(opts: { linkRows: number; leadAfter?: string | null; appts?: number }) {
  const calls: Call[] = []
  const chain = (table: string, op: string, result: unknown) => {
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
      insert: (row: unknown) => { calls.push({ table, op: 'insert', args: [row] }); return chain(table, 'insert', { data: { id: 'new-lead' }, error: null }) },
      update: (row: unknown) => { calls.push({ table, op: 'update', args: [row] }); return chain(table, 'update', { data: Array.from({ length: opts.linkRows }, () => ({ id: 'd1' })), error: null }) },
      delete: () => { calls.push({ table, op: 'delete', args: [] }); return chain(table, 'delete', { error: null }) },
      select: () => chain(table, 'select', table === 'scheduled_appointments' ? { data: Array.from({ length: opts.appts ?? 0 }, () => ({ id: 'a' })) } : { data: { lead_id: opts.leadAfter ?? null } }),
    }),
  }
  return { admin, calls }
}

const deal = { id: 'd1', lead_id: null, customer_id: 'c1', address_text: '1 Main St' }
const cust = { name: 'Melony', phone: '555', email: null, address_text: null }

describe('ensureDealLead', () => {
  it('keeps the lead a deal already has and writes nothing', async () => {
    const { admin, calls } = fakeAdmin({ linkRows: 1 })
    expect(await ensureDealLead(admin, 'o1', 'u1', { ...deal, lead_id: 'L1' }, cust)).toEqual({ ok: true, leadId: 'L1', created: false })
    expect(calls).toHaveLength(0)
  })
  it('makes and links a lead for a deal with none', async () => {
    const { admin, calls } = fakeAdmin({ linkRows: 1 })
    expect(await ensureDealLead(admin, 'o1', 'u1', deal, cust)).toEqual({ ok: true, leadId: 'new-lead', created: true })
    const ins = calls.find((c) => c.op === 'insert')!.args[0] as Record<string, unknown>
    expect(ins).toMatchObject({ org_id: 'o1', homeowner_name: 'Melony', address_text: '1 Main St', status: 'contacted' })
  })
  it('a lost race drops its own lead and uses the winner', async () => {
    const { admin, calls } = fakeAdmin({ linkRows: 0, leadAfter: 'WIN' })
    expect(await ensureDealLead(admin, 'o1', 'u1', deal, cust)).toEqual({ ok: true, leadId: 'WIN', created: false })
    expect(calls.some((c) => c.table === 'leads' && c.op === 'delete')).toBe(true)
  })
})

describe('releaseDealLead', () => {
  it('unlinks and deletes when nothing is booked on it', async () => {
    const { admin, calls } = fakeAdmin({ linkRows: 1 })
    await releaseDealLead(admin, 'o1', 'd1', 'new-lead')
    expect(calls.some((c) => c.table === 'leads' && c.op === 'delete')).toBe(true)
  })
  it('leaves it alone when an appointment hangs on it', async () => {
    const { admin, calls } = fakeAdmin({ linkRows: 1, appts: 1 })
    await releaseDealLead(admin, 'o1', 'd1', 'new-lead')
    expect(calls.some((c) => c.op === 'delete')).toBe(false)
  })
})
