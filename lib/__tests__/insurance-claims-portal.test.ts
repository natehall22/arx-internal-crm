/** @jest-environment node */
/** Claim progress on the portal job card: plain stage words only, owner-switched, insurance jobs of a company with the switch on. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-a'
let insuranceOn = true
let showClaim = true
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async (_o: string, k: string) => (k === 'insurance' ? insuranceOn : false) }))
jest.mock('@/lib/insurance-claims/db', () => ({ loadClaimSettings: async () => ({ portalShowClaim: showClaim }) }))
jest.mock('@/lib/org-trades', () => ({ loadOrgTrades: async () => [], tradeLabel: (s: string | null) => String(s) }))

import { loadPortalJobs } from '@/lib/portal/job-progress'
import { BASE_TERMS } from '@/lib/industry-profiles'
import { CLAIM_STAGES, CLAIM_STAGE_LABELS, DEFAULT_STEP_RULES, HOMEOWNER_NEUTRAL_WORDS, homeownerClaimWords } from '@/lib/insurance-claims/rules'
import fs from 'fs'
import path from 'path'

const job = (id: string, extra: Record<string, unknown> = {}) => ({
  id, org_id: ORG, customer_id: 'c1', status: 'scheduled', address_text: '1 Main St', scheduled_date: null, materials_status: 'not_ordered', sale_amount: 10000,
  allow_close_with_balance: false, close_balance_by: null, project_id: null, linked_proposal_id: null, accepted_proposal_id: null, created_at: '2026-11-01T00:00:00Z',
  internal_notes: 'SECRET-NOTE', job_source: 'insurance', insurance_stage: 'acv_received', ...extra,
})
function load(jobs: Record<string, unknown>[]) {
  const db = createFakeDb({ production_jobs: jobs, work_orders: [], job_payments: [], job_invoices: [], job_invoice_items: [], invoice_payments: [], order_form_contracts: [] })
  return loadPortalJobs(db.client as never, ORG, 'c1', { today: '2026-11-11', exactDays: 3, terms: BASE_TERMS as never, trades: [], oppIds: [], materialsOf: async () => ({ key: 'not_ordered' }) as never })
}
beforeEach(() => { insuranceOn = true; showClaim = true })

describe('portal claim progress', () => {
  it('is hidden on a finished job whose stage was never moved past the early ones, shown once it reaches job complete', async () => {
    expect((await load([job('j1', { status: 'collected', insurance_stage: 'acv_received' })]))[0].claim ?? null).toBeNull()
    expect((await load([job('j1', { status: 'complete', insurance_stage: 'claim_approved' })]))[0].claim ?? null).toBeNull()
    expect((await load([job('j1', { status: 'complete', insurance_stage: 'job_complete' })]))[0].claim?.now).toMatch(/project is complete/)
  })
  it('an unknown stage: neutral "in progress" on an open job, hidden on a finished one', async () => {
    expect((await load([job('j1', { status: 'scheduled', insurance_stage: 'made_up' })]))[0].claim).toEqual(HOMEOWNER_NEUTRAL_WORDS)
    for (const status of ['complete', 'collected']) expect((await load([job('j1', { status, insurance_stage: 'made_up' })]))[0].claim ?? null).toBeNull()
  })
  it('shows the stage in plain words and nothing else about the claim', async () => {
    const [j] = await load([job('j1')])
    expect(j.claim?.now).toMatch(/first payment has arrived/)
    expect(JSON.stringify(j)).not.toMatch(/SECRET-NOTE|insurance_stage|acv_received/)
  })
  it('is hidden when the owner switch or the insurance switch is off, for non-claim jobs, and for cancelled jobs', async () => {
    showClaim = false
    expect((await load([job('j1')]))[0].claim ?? null).toBeNull()
    showClaim = true
    insuranceOn = false
    expect((await load([job('j1')]))[0].claim ?? null).toBeNull()
    insuranceOn = true
    expect((await load([job('j1', { job_source: 'retail' })]))[0].claim ?? null).toBeNull()
    expect((await load([job('j1', { status: 'cancelled' })]))[0].claim ?? null).toBeNull()
  })
})

/** Words a homeowner must never read: internal stage names, strategy / back-office terms, adjuster talk, money. */
const INTERNAL_TERMS = /\b(acv|rcv|depreciation|supplement|contingency|adjuster|carrier|deductible|mortgage|endorse|scope|strategy|override|stage)\b|\$\s?\d|\d{2,}\s?(days?|%)/i

describe('homeowner claim words: one allow-list mapping', () => {
  it('maps every internal stage to plain words, none of them an internal label, step text or term', () => {
    for (const stage of CLAIM_STAGES) {
      const w = homeownerClaimWords(stage)
      expect(Object.keys(w).sort()).toEqual(['next', 'now'])
      expect(w.now.length).toBeGreaterThan(5)
      expect(w.next.length).toBeGreaterThan(5)
      for (const text of [w.now, w.next]) {
        expect(text).not.toMatch(INTERNAL_TERMS)
        expect(text).not.toContain(stage)
        expect(text).not.toContain(CLAIM_STAGE_LABELS[stage])
        expect(text).not.toContain(DEFAULT_STEP_RULES[stage].step || '\u0000')
      }
    }
  })
  it('an unmapped stage (typo, future stage, prototype key, empty, non-string) reads as the neutral "in progress", never the raw value', () => {
    for (const odd of ['made_up_stage', 'Claim_Filed', 'constructor', '__proto__', 'toString', 'hasOwnProperty', '', null, undefined, 7, {}]) {
      expect(homeownerClaimWords(odd)).toEqual(HOMEOWNER_NEUTRAL_WORDS)
    }
    expect(HOMEOWNER_NEUTRAL_WORDS.now).toMatch(/in progress/)
    expect(JSON.stringify(HOMEOWNER_NEUTRAL_WORDS)).not.toMatch(INTERNAL_TERMS)
  })
  it('hands back a copy, so a caller cannot change the shared words', () => {
    const a = homeownerClaimWords('claim_filed')
    a.now = 'changed'
    expect(homeownerClaimWords('claim_filed').now).not.toBe('changed')
  })
  it('the portal card shows the neutral words for an unknown stage on a live insurance job, and leaks nothing else', async () => {
    const [j] = await load([job('j1', { status: 'scheduled', insurance_stage: 'secret_strategy_stage', adjuster_notes: 'ADJUSTER-SAYS-LOWBALL', acv_amount: 987654, supplement_amount: 123456 })])
    expect(j.claim).toEqual(HOMEOWNER_NEUTRAL_WORDS)
    expect(JSON.stringify(j)).not.toMatch(/secret_strategy_stage|ADJUSTER-SAYS|987654|123456|SECRET-NOTE/)
  })
  it('every stage reaches the portal as exactly the mapped words, whatever the owner typed as the staff next step', async () => {
    for (const stage of CLAIM_STAGES) {
      const [j] = await load([job('j1', { status: stage === 'fully_collected' ? 'collected' : 'complete', insurance_stage: stage, next_step: 'STAFF-ONLY-STEP' })])
      if (['contingency_signed', 'claim_filed', 'claim_approved', 'acv_received'].includes(stage)) continue // finished job, stage never moved: hidden (see above)
      expect(j.claim).toEqual(homeownerClaimWords(stage))
      expect(JSON.stringify(j)).not.toMatch(/STAFF-ONLY-STEP/)
    }
  })
  it('only the rules file reads the raw stage-word table: the portal and the emails go through homeownerClaimWords', () => {
    const root = path.resolve(__dirname, '..', '..')
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '.next' || e.name === '__tests__' || e.name.startsWith('.')) continue
        const f = path.join(dir, e.name)
        if (e.isDirectory()) walk(f)
        else if (/\.(ts|tsx)$/.test(e.name) && f !== path.join(root, 'lib/insurance-claims/rules.ts') && fs.readFileSync(f, 'utf8').includes('HOMEOWNER_STAGE_WORDS')) offenders.push(path.relative(root, f))
      }
    }
    for (const d of ['app', 'components', 'lib']) walk(path.join(root, d))
    expect(offenders).toEqual([])
  })
})
