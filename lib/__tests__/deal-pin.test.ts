import { readFileSync } from 'fs'
import { join } from 'path'

import { resolvePinnedDeal } from '@/lib/deal-pin'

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
    expect(await resolvePinnedDeal(db(base()), 'o1', 'L1', 'A')).toEqual({ ok: true, dealId: 'A', leadHasClosedDeal: true })
  })
  it('a lead whose own deal is open is not protected', async () => {
    const t = base(); t.opportunities[0].status = 'open'
    expect(await resolvePinnedDeal(db(t), 'o1', 'L1', 'A')).toEqual({ ok: true, dealId: 'A', leadHasClosedDeal: false })
  })
  it('a deal of another customer cannot be pinned to the lead', async () => {
    expect(await resolvePinnedDeal(db(base()), 'o1', 'L1', 'X')).toMatchObject({ ok: false, status: 404 })
  })
  it('another company\'s deal is not found', async () => {
    expect(await resolvePinnedDeal(db(base()), 'o2', 'L1', 'A')).toMatchObject({ ok: false, status: 404 })
  })
  it('a closed deal is refused', async () => {
    expect(await resolvePinnedDeal(db(base()), 'o1', 'L1', 'LOST')).toMatchObject({ ok: false, status: 409 })
  })
  it('the lead\'s own deal pins to itself', async () => {
    const t = base(); t.opportunities[0].status = 'open'
    expect(await resolvePinnedDeal(db(t), 'o1', 'L1', 'W')).toMatchObject({ ok: true, dealId: 'W' })
  })
})

describe('/api/canvass/lead pins the booking to the named deal', () => {
  const s = readFileSync(join(process.cwd(), 'app/api/canvass/lead/route.ts'), 'utf8')
  it('validates, protects a closed lead\'s fields, and picks the pinned deal instead of the newest', () => {
    expect(s).toContain('resolvePinnedDeal(supabase, profile.org_id, leadId')
    for (const k of ['status', 'inspection_scheduled_for', 'inspection_scheduled_at', 'closer_user_id']) expect(s).toContain(`delete leadPayload.${k}`)
    expect(s).toMatch(/pinnedOpportunityId\s*\?\s*\{ data: \{ id: pinnedOpportunityId \} \}/)
  })
  it('the lead route forwards opportunity_id', () => {
    expect(readFileSync(join(process.cwd(), 'app/api/leads/[id]/schedule-inspection/route.ts'), 'utf8')).toContain('opportunity_id: body.opportunity_id.trim()')
  })
})
