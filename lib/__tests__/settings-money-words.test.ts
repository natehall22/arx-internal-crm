import { paymentPayerChoices, paymentPayerLabel, paymentTypeChoices, paymentTypeLabel, defaultPaymentType, ALL_PAYMENT_TYPES } from '@/lib/payment-options'
import { priceListDeleteBlock, priceListRetireBlock } from '@/lib/price-list-access'
import { dealDeleteBlock, canDeleteDeal, loadDealDeleteFacts, deleteDealGuarded } from '@/lib/deal-delete-guard'
import { resolveOrgProfile, t } from '@/lib/org-profile'
import { BASE_TERMS } from '@/lib/industry-profiles'
import { proposalCountLabel, visitDone } from '@/lib/customer-file/stage'
import { timeZoneLabel } from '@/lib/timezone'
import { readFileSync } from 'fs'
import { join } from 'path'

const prof = (id: string) => resolveOrgProfile({ profile: { id, version: 99 } })

describe('payment options per company', () => {
  it('roofing keeps the old lists, labels and default', () => {
    for (const insuranceOn of [true, false]) {
      const i = { profileId: 'roofing', insuranceOn }
      expect(paymentTypeChoices(i)).toEqual(['deposit', 'insurance_acv', 'insurance_supplement', 'deductible', 'final', 'other'])
      expect(paymentPayerChoices(i)).toEqual(['homeowner', 'insurance', 'financing', 'other'])
      expect(defaultPaymentType(i)).toBe('deposit')
    }
    expect(paymentTypeChoices({ profileId: undefined, insuranceOn: false })).toContain('insurance_acv')
    expect(paymentTypeLabel('roofing', 'final')).toBe('Final Payment')
    expect(paymentPayerLabel('roofing', 'homeowner')).toBe('Homeowner')
  })
  it('lawn: no insurance, Payment is the default, customer wording', () => {
    const i = { profileId: 'lawn_landscape', insuranceOn: false }
    expect(paymentTypeChoices(i)).toEqual(['deposit', 'payment', 'final', 'other'])
    expect(paymentPayerChoices(i)).toEqual(['homeowner', 'financing', 'other'])
    expect(defaultPaymentType(i)).toBe('payment')
    expect(paymentPayerLabel('lawn_landscape', 'homeowner')).toBe('Customer')
    expect(paymentTypeLabel('lawn_landscape', 'final')).toBe('Final payment')
  })
  it('insurance feature adds the insurance types and payers to a non-roofing company', () => {
    const i = { profileId: 'lawn_landscape', insuranceOn: true }
    expect(paymentTypeChoices(i)).toEqual(['deposit', 'insurance_acv', 'insurance_supplement', 'deductible', 'payment', 'final', 'other'])
    expect(paymentPayerChoices(i)).toEqual(['homeowner', 'insurance', 'financing', 'other'])
  })
  it('until the database takes the newer values, only the older ones are offered (default Other)', () => {
    const i = { profileId: 'home_builder', insuranceOn: false, extended: false }
    expect(paymentTypeChoices(i)).toEqual(['deposit', 'final', 'other'])
    expect(paymentPayerChoices(i)).toEqual(['homeowner', 'financing', 'other'])
    expect(defaultPaymentType(i)).toBe('other')
    expect(paymentTypeChoices({ profileId: 'roofing', insuranceOn: true, extended: false })).toContain('insurance_acv')
  })
  it('home builder also gets Draw and Builder', () => {
    const i = { profileId: 'home_builder', insuranceOn: false }
    expect(paymentTypeChoices(i)).toEqual(['deposit', 'payment', 'draw', 'final', 'other'])
    expect(paymentPayerChoices(i)).toEqual(['homeowner', 'builder', 'financing', 'other'])
  })
  it('every offered value is a known stored value (route + DB check list)', () => {
    for (const id of ['roofing', 'lawn_landscape', 'exterior_cleaning', 'home_builder']) {
      for (const on of [true, false]) for (const ty of paymentTypeChoices({ profileId: id, insuranceOn: on })) expect(ALL_PAYMENT_TYPES).toContain(ty)
    }
  })
  it('the migration allows exactly the app list', () => {
    const sql = readFileSync(join(__dirname, '../../supabase/migrations/202612010150_job_payments_more_types.sql'), 'utf8')
    for (const v of ALL_PAYMENT_TYPES) expect(sql).toContain(`'${v}'`)
    expect(sql).toContain("'builder'")
  })
})

describe('price list guards', () => {
  const none = { isDefault: false, customers: 0, quotes: 0, itemUses: 0 }
  it('delete only when nothing references it', () => {
    expect(priceListDeleteBlock(none)).toBeNull()
    expect(priceListDeleteBlock({ ...none, isDefault: true })).toMatch(/default/)
    expect(priceListDeleteBlock({ ...none, customers: 2 })).toMatch(/2 customers are set to it.*Retire/)
    expect(priceListDeleteBlock({ ...none, quotes: 1 })).toMatch(/1 quote was made from it/)
    expect(priceListDeleteBlock({ ...none, itemUses: 3 })).toMatch(/3 lines and settings use its items/)
  })
  it('the default list cannot be retired', () => {
    expect(priceListRetireBlock({ isDefault: true })).toMatch(/default/)
    expect(priceListRetireBlock({ isDefault: false })).toBeNull()
  })
})

describe('deal delete guard', () => {
  const clean = { status: 'open', contracts: 0, jobs: 0, payments: 0, invoices: 0 }
  it('allows a deal that never became a sale', () => {
    expect(dealDeleteBlock(clean)).toBeNull()
    expect(dealDeleteBlock({ ...clean, status: 'lost' })).toBeNull()
  })
  it.each([
    [{ status: 'won' }, /won/],
    [{ contracts: 1 }, /contract/],
    [{ jobs: 1 }, /job/],
    [{ payments: 1 }, /payments/],
    [{ invoices: 1 }, /invoices/],
  ])('refuses %j with a plain message that points to Cancel job / Mark as lost', (patch, re) => {
    const msg = dealDeleteBlock({ ...clean, ...patch })
    expect(msg).toMatch(re)
    expect(msg).toMatch(/Cancel job/)
    expect(msg).toMatch(/Mark as lost/)
  })
  it('only admins, owners and super admins', () => {
    expect(canDeleteDeal({ role: 'admin' })).toBe(true)
    expect(canDeleteDeal({ role: 'owner' })).toBe(true)
    expect(canDeleteDeal({ role: 'operations', is_super_admin: true })).toBe(true)
    expect(canDeleteDeal({ role: 'sales_manager' })).toBe(false)
    expect(canDeleteDeal(null)).toBe(false)
  })
  it('the facts loader sees a won deal with a job and money (fake client)', async () => {
    const tables: Record<string, any> = {
      opportunities: { data: { id: 'o1', status: 'won' } },
      order_form_contracts: { count: 1 },
      projects: { data: [{ id: 'p1' }] },
      proposals: { data: [] },
      production_jobs: { data: [{ id: 'j1' }] },
      job_payments: { count: 2 },
      job_invoices: { count: 1 },
    }
    const chain = (r: any): any => {
      const o: any = { select: () => o, eq: () => o, in: () => o, maybeSingle: async () => ({ data: r.data ?? null, error: null }), then: (res: any) => res({ data: r.data ?? [], count: r.count ?? 0, error: null }) }
      return o
    }
    const admin: any = { from: (t: string) => chain(tables[t]) }
    const facts = await loadDealDeleteFacts(admin, 'org1', 'o1')
    expect(facts).toEqual({ status: 'won', contracts: 1, jobs: 1, payments: 2, invoices: 1, approvals: 0 })
    expect(dealDeleteBlock(facts!)).toMatch(/won/)
  })
  it('the route checks the guard before any child delete', () => {
    const src = readFileSync(join(__dirname, '../../app/api/opportunities/[id]/route.ts'), 'utf8')
    const del = src.slice(src.indexOf('export async function DELETE'))
    expect(del.indexOf('deleteDealGuarded(')).toBeGreaterThan(0)
    expect(del.indexOf('dealDeleteBlock(')).toBeGreaterThan(0)
    // both the one-transaction path and the fallback check come before any child delete
    expect(del.indexOf('deleteDealGuarded(')).toBeLessThan(del.indexOf('dealDeleteBlock('))
    expect(del.indexOf('dealDeleteBlock(')).toBeLessThan(del.indexOf('.delete()'))
  })
})

describe('roofing words stay, other companies get theirs', () => {
  it('roofing terms equal today’s words', () => {
    const roof = prof('roofing')
    expect([t(roof, 'addOn'), t(roof, 'addOns'), t(roof, 'proposalSettings'), t(roof, 'subLabel')]).toEqual(['Adder', 'Adders', 'Proposal Settings', 'Sub'])
    expect(BASE_TERMS.addOns).toBe('Adders')
  })
  it('lawn, exterior cleaning and builder use neutral words', () => {
    for (const id of ['lawn_landscape', 'exterior_cleaning', 'home_builder']) {
      const p = prof(id)
      expect([t(p, 'addOn'), t(p, 'addOns'), t(p, 'proposalSettings')]).toEqual(['Add-on', 'Add-ons', 'Quotes & price book'])
    }
    expect(t(prof('lawn_landscape'), 'subLabel')).toBe('Crew')
    expect(t(prof('home_builder'), 'subLabel')).toBe('Trade partner')
  })
})

describe('customer file consistency', () => {
  it('the visit is done once an outcome exists or the deal is past it', () => {
    expect(visitDone({ outcome: null, hasProposal: false, signed: false, hasJob: false })).toBe(false)
    expect(visitDone({ outcome: 'x', hasProposal: false, signed: false, hasJob: false })).toBe(true)
    expect(visitDone({ outcome: null, hasProposal: true, signed: false, hasJob: false })).toBe(true)
    expect(visitDone({ outcome: null, hasProposal: false, signed: true, hasJob: false })).toBe(true)
    expect(visitDone({ outcome: null, hasProposal: false, signed: false, hasJob: false, appointmentCompleted: true })).toBe(true)
  })
  it('quotes read by status; a signed contract reads accepted', () => {
    expect(proposalCountLabel(1, 0, false)).toBe('1 · open')
    expect(proposalCountLabel(1, 0, true)).toBe('1 · accepted')
    expect(proposalCountLabel(1, 1, false)).toBe('1 · accepted')
    expect(proposalCountLabel(3, 1, true, 1)).toBe('3 · 1 accepted, 1 open, 1 declined')
    expect(proposalCountLabel(0, 0, false)).toBe('0')
  })
})

describe('time zone label', () => {
  it('plain words, never the raw id', () => {
    expect(timeZoneLabel('America/New_York')).toBe('Eastern Time')
    expect(timeZoneLabel('America/Chicago')).toBe('Central Time')
    expect(timeZoneLabel('Not/AZone')).toBe('AZone')
    expect(timeZoneLabel('UTC')).toBe('UTC')
    expect(timeZoneLabel('')).toBe('')
  })
})

describe('guarded deal delete (one transaction)', () => {
  const rpc = (result: { data?: unknown; error?: { code?: string; message: string } | null }) =>
    ({ rpc: jest.fn().mockResolvedValue({ data: result.data ?? null, error: result.error ?? null }) }) as never

  it('reports deleted, not found and blocked from the function answer', async () => {
    expect(await deleteDealGuarded(rpc({ data: { found: true, deleted: true } }), 'o', 'd')).toEqual({ outcome: 'deleted' })
    expect(await deleteDealGuarded(rpc({ data: { found: false, deleted: false } }), 'o', 'd')).toEqual({ outcome: 'not_found' })
    const blocked = await deleteDealGuarded(rpc({ data: { found: true, deleted: false, status: 'open', approvals: 1 } }), 'o', 'd')
    expect(blocked.outcome).toBe('blocked')
    expect((blocked as { message: string }).message).toMatch(/a quote was approved/)
  })

  it('says unavailable when the function is not installed, and throws on any other failure', async () => {
    expect(await deleteDealGuarded(rpc({ error: { code: 'PGRST202', message: 'missing' } }), 'o', 'd')).toEqual({ outcome: 'unavailable' })
    await expect(deleteDealGuarded(rpc({ error: { code: 'XX000', message: 'boom' } }), 'o', 'd')).rejects.toThrow()
  })
})
