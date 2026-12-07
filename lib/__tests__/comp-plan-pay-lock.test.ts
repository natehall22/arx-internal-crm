/**
 * PAY LOCK for the comp plans redesign (Nathan, 2026-12-07): the screen changed, pay must not. This runs the original
 * company's real setup (as of 2026-12-07; ids shortened) through the UNCHANGED pay engine — the plan calculator and the
 * derived-line builder payroll uses — and pins every amount. If this test changes, someone's pay changed.
 *
 * Setup: Nathan = Sales Manager 7% (primary) + Closer Manager team override 1% (closer lane) from 2026-10-23;
 * Cam / Tim / Travis / Jason / test account report to Nathan; Cam on Closer 7%; Tim + Travis on the sales_rep default
 * (Closer); Jason on the canvasser default (FM 2.0, 3%, turned off — still pays); inspection 1.5%, self-gen 6%.
 */
import { calculateCommissionFromPlanForSale, type CompPlanForCalc } from '@/lib/calculate-commission-from-plan'
import { buildAdditiveParticipantsForJob, type DerivedCommissionContext } from '@/lib/job-derived-commission-lines'

const SALE = '2026-11-20'
const BASE = 20000

const plans: Record<string, CompPlanForCalc> = {
  closer: { id: 'closer', plan_type: 'percentage', base_percentage: 7 },
  salesmgr: { id: 'salesmgr', plan_type: 'percentage', base_percentage: 7 },
  fm2: { id: 'fm2', plan_type: 'percentage', base_percentage: 3, is_active: false },
}

const ctx = (overlayPlanId: string): DerivedCommissionContext => ({
  rateHistory: [
    { inspectionRatePercent: 1.5, managerOverrideRatePercent: 0, selfGenRatePercent: 0, effectiveFrom: '2026-08-07' },
    { inspectionRatePercent: 1.5, managerOverrideRatePercent: 0, selfGenRatePercent: 6, effectiveFrom: '2026-08-19' },
  ],
  inspectorByOpportunity: new Map([['opp-inspected', 'jason']]),
  managerAssignments: ['cam', 'tim', 'travis', 'jason', 'test'].map((u) => ({
    id: `m-${u}`,
    userId: u,
    managerUserId: 'nathan',
    effectiveFrom: u === 'jason' ? '2026-11-13' : '2026-08-07',
    effectiveTo: null,
  })),
  userActiveHistory: [],
  managementOverlayAssignments: [
    { assignmentId: 'o1', managerUserId: 'nathan', compPlanId: overlayPlanId, lane: 'closer', effectiveFrom: '2026-10-23', effectiveTo: null },
  ],
  managementOverlayPlanVersions: [{ versionId: 'v1', compPlanId: overlayPlanId, lane: 'closer', ratePercent: 1, effectiveFrom: '2026-10-23' }],
  compAssignments: ['nathan', 'cam', 'tim', 'travis', 'jason'].map((u) => ({ userId: u, effectiveFrom: '2026-08-07', effectiveTo: null, isManagerPlan: u === 'nathan' })),
  selfGenByOpportunity: new Map([['opp-selfgen', { isSelfGenerated: true, source: null, ownerUserId: 'cam', setterUserId: null }]]),
})

function derived(job: { opp: string | null; setter: string | null; closer: string | null }, overlayPlanId = 'closermgr') {
  return buildAdditiveParticipantsForJob({
    explicit: [],
    context: ctx(overlayPlanId),
    opportunityId: job.opp,
    setterUserId: job.setter,
    salespersonId: job.closer,
    opportunityOwnerUserId: job.closer,
    saleDate: SALE,
  }).participants.map((p) => ({ userId: p.userId, role: p.role, percent: p.overridePercent, dollars: Math.round(BASE * (p.overridePercent ?? 0)) / 100 }))
}

const own = (planId: string) =>
  calculateCommissionFromPlanForSale({ plan: plans[planId], commissionableAmount: BASE, periodSits: 0, periodClosingRatePct: null, overridePercentage: null }).totalAmount

describe('pay is unchanged by the comp plans redesign (original company, $20,000 base)', () => {
  it('own plan amounts', () => {
    expect(own('salesmgr')).toBe(1400) // Nathan 7%
    expect(own('closer')).toBe(1400) // Cam, and Tim / Travis by default
    expect(own('fm2')).toBe(600) // Jason by the (turned-off) canvasser default
  })

  it('Nathan closes his own deal: 1% team override on his own sale (he has reports)', () => {
    expect(derived({ opp: 'opp-a', setter: null, closer: 'nathan' })).toEqual([{ userId: 'nathan', role: 'closer_manager_override', percent: 1, dollars: 200 }])
  })

  it('Cam closes: Nathan gets 1%; a self-generated deal also pays Cam 6%', () => {
    expect(derived({ opp: 'opp-a', setter: null, closer: 'cam' })).toEqual([{ userId: 'nathan', role: 'closer_manager_override', percent: 1, dollars: 200 }])
    expect(derived({ opp: 'opp-selfgen', setter: null, closer: 'cam' })).toEqual([
      { userId: 'nathan', role: 'closer_manager_override', percent: 1, dollars: 200 },
      { userId: 'cam', role: 'self_gen', percent: 6, dollars: 1200 },
    ])
  })

  it('Jason sets, Tim closes, Jason inspected: setter lane pays nobody (no setter overlay); inspection 1.5% to Jason', () => {
    expect(derived({ opp: 'opp-inspected', setter: 'jason', closer: 'tim' })).toEqual([
      { userId: 'jason', role: 'inspector', percent: 1.5, dollars: 300 },
      { userId: 'nathan', role: 'closer_manager_override', percent: 1, dollars: 200 },
    ])
  })

  it('a team override held on a PRIMARY plan id (one plan, both parts) pays exactly the same', () => {
    for (const job of [
      { opp: 'opp-a', setter: null, closer: 'nathan' },
      { opp: 'opp-selfgen', setter: null, closer: 'cam' },
      { opp: 'opp-inspected', setter: 'jason', closer: 'tim' },
    ]) {
      expect(derived(job, 'salesmgr')).toEqual(derived(job, 'closermgr'))
    }
  })
})
