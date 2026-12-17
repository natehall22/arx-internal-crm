import type { PayrollStatementPayload } from '@/lib/payroll-statement'

/** Fake pay weeks for the pay statement Detail column (no real people). */
const period = { id: 'p-1213', label: 'Week ending 2026-12-13', cutoffAt: '2026-12-14T04:59:00Z', startAt: '2026-12-08T05:00:00Z', endAt: '2026-12-14T04:59:00Z', payDate: '2026-12-19', status: 'locked' }
const deal = (jobId: string, jobNumber: string, customerName: string, address: string, dealTotal: number, role = 'sales_rep') =>
  ({ jobId, jobNumber, customerName, address, holdStatus: null, ntpDate: null, installDate: null, commissionableAmount: null, role, ntpCommission: 0, revenueCommission: dealTotal, premierPricingCommission: 0, overrideAmount: null, dealTotal })

/** 3 commission jobs (one paid on two lines: closer + setter), an hourly line, a bonus, a sit/sale line, a fix and a chargeback. */
export function fullWeek(): PayrollStatementPayload {
  const deals = [
    deal('j1', '26-0052', 'Jordan Miller', '418 Oak Hollow Dr', 1200),
    deal('j2', '26-0055', 'Priya Natarajan', '77 Brook Ln', 837),
    deal('j3', '26-0058', 'Sam Ortiz', '12 Ridge Ct', 200),
    deal('j3', '26-0058', 'Sam Ortiz', '12 Ridge Ct', 100, 'setter'),
  ]
  const hourly = { regularHours: 10, overtimeHours: 2, hourlyRate: 20, regularEarnings: 200, overtimeEarnings: 60, total: 260, notes: null }
  const periodUnits = { components: [{ unitType: 'sit', label: 'Sit pay', count: 2, rate: 25, amount: 50 }], lines: [], total: 50, sitCount: 2, saleCount: 0 } as never
  const bonuses = [{ id: 'b1', bonusType: 'storm_week', description: 'Storm week spiff', amount: 150 }]
  const adjustments = [{ id: 'a1', kind: 'fix', reason: 'Gutter credit', amount: -40 }]
  const chargebacks = [
    { chargebackId: 'c1', appliedAmount: 60, reason: 'Customer cancelled after install date moved', jobId: 'j9', jobLabel: '26-0031 · Dana Reyes · 5 Elm St' },
    { chargebackId: 'c1', appliedAmount: 15, reason: 'Customer cancelled after install date moved', jobId: 'j9', jobLabel: '26-0031 · Dana Reyes · 5 Elm St' },
  ]
  const grossCommission = 2337
  const chargebacksApplied = 75
  const net = grossCommission + 260 + 50 + 150 - 40 - chargebacksApplied
  return {
    period,
    rep: { id: 'u1', name: 'Taylor Brooks' },
    deals,
    hourly,
    periodUnits,
    totals: { grossCommission, hourlyEarnings: 260, periodUnitEarnings: 50, bonusEarnings: 150, adjustments: -40, chargebacksApplied, netPayout: net, hasDeficit: false },
    chargebacks,
    bonuses,
    adjustments,
  }
}

/** Nothing earned: no deals, no hours row, no chargebacks. */
export function emptyWeek(): PayrollStatementPayload {
  return {
    period,
    rep: { id: 'u2', name: 'Casey Lin' },
    deals: [],
    hourly: null,
    periodUnits: null,
    totals: { grossCommission: 0, hourlyEarnings: 0, periodUnitEarnings: 0, bonusEarnings: 0, adjustments: 0, chargebacksApplied: 0, netPayout: 0, hasDeficit: false },
    chargebacks: [],
    bonuses: [],
    adjustments: [],
  }
}

/** 60 commission jobs: the list runs past one page. */
export function manyWeek(): PayrollStatementPayload {
  const deals = Array.from({ length: 60 }, (_, i) => deal(`j${i}`, `26-${String(100 + i).padStart(4, '0')}`, `Customer Number ${i + 1}`, `${100 + i} Long Meadow Parkway`, 100 + i))
  const gross = deals.reduce((s, d) => s + d.dealTotal, 0)
  return { ...emptyWeek(), rep: { id: 'u3', name: 'Morgan Diaz' }, deals, totals: { ...emptyWeek().totals, grossCommission: gross, netPayout: gross } }
}
