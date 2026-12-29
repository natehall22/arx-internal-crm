import { readFileSync } from 'fs'
import { join } from 'path'

import { resolvePinnedDeal } from '@/lib/deal-pin'

const ADMIN = { id: 'u1', org_id: 'o1', role: 'admin' }
type Row = Record<string, any>
function db(tables: Record<string, Row[]>) {
  const q = (table: string) => {
    let rows = tables[table] ?? []
    const b: any = {
      select() { return b },
      eq(k: string, v: unknown) { rows = rows.filter((r) => r[k] === v); return b },
      neq(k: string, v: unknown) { rows = rows.filter((r) => r[k] !== v); return b },
      in(k: string, vs: unknown[]) { rows = rows.filter((r) => vs.includes(r[k])); return b },
      limit() { return b },
      maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }) },
      then(res: any) { return Promise.resolve({ data: rows, error: null }).then(res) },
    }
    return b
  }
  return { from: q } as any
}

// Customer c1's one lead L1 belongs to a WON deal W; the add-on deal A has no lead.
const base = () => ({
  opportunities: [
    { id: 'W', org_id: 'o1', status: 'won', customer_id: 'c1', lead_id: 'L1' },
    { id: 'A', org_id: 'o1', status: 'open', customer_id: 'c1', lead_id: null },
    { id: 'X', org_id: 'o1', status: 'open', customer_id: 'c2', lead_id: null },
    { id: 'LOST', org_id: 'o1', status: 'lost', customer_id: 'c1', lead_id: null },
  ],
  leads: [{ id: 'L1', org_id: 'o1', customer_id: null }],
})

describe('resolvePinnedDeal', () => {
  it('won-lead customer: the add-on deal is the one pinned, and the lead is flagged so its status does not move', async () => {
    expect(await resolvePinnedDeal(db(base()), 'o1', 'L1', 'A', ADMIN)).toEqual({ ok: true, dealId: 'A', leadHasClosedDeal: true })
  })
  it('a lead whose own deal is open is not protected', async () => {
    const t = base(); t.opportunities[0].status = 'open'
    expect(await resolvePinnedDeal(db(t), 'o1', 'L1', 'A', ADMIN)).toEqual({ ok: true, dealId: 'A', leadHasClosedDeal: false })
  })
  it('a deal of another customer cannot be pinned to the lead', async () => {
    expect(await resolvePinnedDeal(db(base()), 'o1', 'L1', 'X', ADMIN)).toMatchObject({ ok: false, status: 404 })
  })
  it('another company\'s deal is not found', async () => {
    expect(await resolvePinnedDeal(db(base()), 'o2', 'L1', 'A', ADMIN)).toMatchObject({ ok: false, status: 404 })
  })
  it('a closed deal is refused', async () => {
    expect(await resolvePinnedDeal(db(base()), 'o1', 'L1', 'LOST', ADMIN)).toMatchObject({ ok: false, status: 409 })
  })
  it('the lead\'s own deal pins to itself', async () => {
    const t = base(); t.opportunities[0].status = 'open'
    expect(await resolvePinnedDeal(db(t), 'o1', 'L1', 'W', ADMIN)).toMatchObject({ ok: true, dealId: 'W' })
  })
})

describe('resolvePinnedDeal viewer scope', () => {
  it('a rep cannot pin another rep\'s deal (same answer as not found)', async () => {
    const d = { ...db(base()), rpc: async () => ({ data: [], error: null }) }
    expect(await resolvePinnedDeal(d, 'o1', 'L1', 'A', { id: 'rep1', org_id: 'o1', role: 'rep' })).toMatchObject({ ok: false, status: 404 })
  })
  it('a rep can pin a deal in their scope', async () => {
    const d = { ...db(base()), rpc: async () => ({ data: ['A'], error: null }) }
    expect(await resolvePinnedDeal(d, 'o1', 'L1', 'A', { id: 'rep1', org_id: 'o1', role: 'rep' })).toMatchObject({ ok: true })
  })
})

describe('/api/canvass/lead pins the booking to the named deal', () => {
  const s = readFileSync(join(process.cwd(), 'app/api/canvass/lead/route.ts'), 'utf8')
  it('validates, and picks the pinned deal instead of the newest', () => {
    expect(s).toContain('resolvePinnedDeal(supabase, profile.org_id, leadId')
    expect(s).toMatch(/pinnedOpportunityId\s*\?\s*\{ data: \{ id: pinnedOpportunityId \} \}/)
  })
  // What it does is tested on the real route in pin-edit-keeps-booking.test.ts ("a lead with a closed deal").
  it('a booking writes an existing lead in ONE place, after the visit exists and never for a lead with a closed deal', () => {
    const writes = Array.from(s.matchAll(/\.from\('leads'\)\s*\.update\((\w+|\{)/g)).map((m) => m[1])
    expect(writes).toEqual(['updatePayload', 'booked'])
    expect(s).toMatch(/if \(appointmentId && !protectLeadCloser\) \{\s*const booked = bookedLeadFields\(\)/)
  })
  it('the lead route forwards opportunity_id', () => {
    expect(readFileSync(join(process.cwd(), 'app/api/leads/[id]/schedule-inspection/route.ts'), 'utf8')).toContain('opportunity_id: body.opportunity_id.trim()')
  })
})
