/**
 * "What could I make?" — the ONE pay calculator's maths (components/PayCalculator.tsx). Pure and browser-safe.
 * It holds no pay rule of its own: every dollar comes from the functions payroll runs (plan math, self-generated line, pool cap,
 * overtime split, hourly earnings). What a person's plan and rates are comes from lib/pay-calculator-db.ts.
 */
import {
  calculateCommissionFromPlanForSale,
  sumHybridSaleComponents,
  volumeBonusTierMetric,
  type CompPlanForCalc,
  type VolumeBonusRow,
} from '@/lib/calculate-commission-from-plan'
import { closingRatePct, commissionPoolCap, poolKey, resolveAdditiveParticipantAmount, scaleCommissionsToPool } from '@/lib/commission-payroll'
import { formatCompPlanUnitShortLabel } from '@/lib/comp-plan-unit-types'
import { formatMoney } from '@/lib/format'
import { withDerivedSelfGen } from '@/lib/job-self-gen-attribution'
import { roundMoney } from '@/lib/money'
import { splitOvertime } from '@/lib/time-tracking'
import { computeHourlyEarnings } from '@/lib/weekly-payroll/hourly-earnings'

export type PayCalcPlan = CompPlanForCalc & { unit_rate?: number | null; unit_type?: string | null; is_manager_plan?: boolean | null }

/** What GET /api/user/comp-plan?calculator=1 answers about the signed-in person. `plan: null` = payroll finds no pay plan for them today. */
export type PayCalcSetup = {
  plan: PayCalcPlan | null
  overridePercentage: number | null
  hourlyRate: number | null
  overtimeAfterHours: number
  /** The company's extra percent on a job the closer found. Always 0 for setters: payroll never pays it to them. */
  selfGenRatePercent: number
  side: 'closer' | 'setter'
  /** Their own recent sales, only when there are enough to go by. `avgPrice` is null for people who may not see job prices. */
  recent: { jobs: number; perMonth: number; avgPrice: number | null } | null
}

export type PayCalcInputs = { jobs: number; price: number; found: number; sits: number; hours: number; units: Record<string, number> }

export const PAY_CALC_MAX = { jobs: 999, price: 9_999_999, sits: 999, hours: 168, units: 9_999, goal: 9_999_999 } as const
const WEEKS_PER_MONTH = 52 / 12
const ME = 'me'

/** A typed number: commas, $ and letters dropped, never negative, never past `max`. Blank = 0. */
export function parseTyped(text: string, max: number, decimals = false): number {
  const n = Number(text.replace(/[^\d.]/g, '').replace(/(\..*?)\..*$/, '$1'))
  if (!Number.isFinite(n)) return 0
  return Math.min(max, decimals ? roundMoney(n) : Math.floor(n))
}

/** Per-unit pay rows (unit plans and hybrid per-unit parts), same type added together. */
function unitRates(plan: PayCalcPlan): Array<{ unitType: string; rate: number }> {
  const rows =
    plan.plan_type === 'unit_based'
      ? [{ unit_type: plan.unit_type, rate: plan.unit_rate }]
      : plan.plan_type === 'hybrid'
        ? (plan.hybrid_components ?? []).filter((c) => c.type === 'per_unit')
        : []
  const out = new Map<string, number>()
  for (const r of rows) {
    const rate = Number(r.rate)
    if (Number.isFinite(rate) && rate > 0) out.set(r.unit_type || 'unit', roundMoney((out.get(r.unit_type || 'unit') ?? 0) + rate))
  }
  return Array.from(out, ([unitType, rate]) => ({ unitType, rate }))
}

/** Bonus tiers payroll would really pay this person: a setter never has a close rate, a flat plan ignores percent tiers. */
function liveTiers(setup: PayCalcSetup): VolumeBonusRow[] {
  const plan = setup.plan
  if (!plan || !paysPerSale(setup)) return []
  return (Array.isArray(plan.volume_bonuses) ? plan.volume_bonuses : []).filter((t) => {
    const metric = volumeBonusTierMetric(t.tier_metric)
    if (!metric || !(Number(t.bonus_value) > 0)) return false
    if (metric === 'closing_rate' && setup.side === 'setter') return false
    return t.bonus_type === 'flat' || (t.bonus_type === 'percentage' && plan.plan_type !== 'flat_rate')
  })
}

function percentPays(setup: PayCalcSetup): boolean {
  const { plan, overridePercentage } = setup
  if (!plan || ['flat_rate', 'hourly', 'unit_based'].includes(plan.plan_type)) return false
  if (plan.plan_type === 'hybrid') {
    const h = sumHybridSaleComponents(plan.hybrid_components)
    return h.hasSaleBasedComponent && (overridePercentage ?? h.percentRate) > 0
  }
  if (overridePercentage != null) return overridePercentage > 0
  if (Number(plan.base_percentage) > 0) return true
  return plan.plan_type === 'tiered' && (plan.tiers ?? []).some((t) => Number(t.rate) > 0)
}

function paysPerSale(setup: PayCalcSetup): boolean {
  const { plan } = setup
  if (!plan) return false
  if (plan.plan_type === 'flat_rate') return Number(plan.flat_amount ?? plan.flat_rate ?? 0) > 0
  if (plan.plan_type === 'hybrid' && sumHybridSaleComponents(plan.hybrid_components).flatPerJob > 0) return true
  return percentPays(setup)
}

export type Driver = { kind: 'jobs' | 'sits' | 'hours' } | { kind: 'unit'; unitType: string }
export type PayCalcAsks = { /** The plan itself pays on each sale (percent or flat). */ perSale: boolean; jobs: boolean; price: boolean; found: boolean; sits: boolean; hours: boolean; units: string[]; closeRate: boolean; /** What "work backwards" counts. null = nothing on this plan pays. */ driver: Driver | null }

/** Only the questions this person's plan uses. */
export function asksFor(setup: PayCalcSetup): PayCalcAsks {
  const perSale = paysPerSale(setup)
  const units = setup.plan ? unitRates(setup.plan).map((u) => u.unitType) : []
  const tiers = liveTiers(setup)
  const closeRate = tiers.some((t) => volumeBonusTierMetric(t.tier_metric) === 'closing_rate')
  const jobs = perSale || units.includes('sale')
  const sits = tiers.length > 0 || units.includes('sit')
  const hours = Boolean(setup.plan && setup.hourlyRate && setup.hourlyRate > 0)
  const other = units.filter((u) => u !== 'sale' && u !== 'sit')
  const driver: Driver | null = jobs ? { kind: 'jobs' } : units.includes('sit') ? { kind: 'sits' } : other.length ? { kind: 'unit', unitType: other[0] } : hours ? { kind: 'hours' } : null
  // Payroll pays the self-generated line on top of ANY plan (hourly and unit plans too), to whoever closed the job.
  const found = driver !== null && setup.side === 'closer' && setup.selfGenRatePercent > 0
  return { perSale, jobs, price: percentPays(setup) || found, found, sits, hours, units: other, closeRate, driver }
}

/** Where the inputs begin: their own recent numbers, else one job at a round price (clearly an example, never a company figure). */
export function startingInputs(setup: PayCalcSetup): PayCalcInputs {
  const asks = asksFor(setup)
  const units = Object.fromEntries(asks.units.map((u) => [u, 10]))
  // Paid by the sit: 10 as an example. Sits that only feed a bonus tier start blank, so no bonus is shown that nobody typed.
  const paidPerSit = Boolean(setup.plan && unitRates(setup.plan).some((u) => u.unitType === 'sit'))
  return { jobs: setup.recent?.perMonth ?? 1, price: setup.recent?.avgPrice ?? 10_000, found: 0, sits: paidPerSit ? 10 : 0, hours: 40, units }
}

/** One job's pay to this person, after the job's pool cap (their own lines only: nobody else's pay is known here). */
function payForOneJob(setup: PayCalcSetup, price: number, found: boolean, sits: number, closeRatePct: number | null): { net: number; flatBonus: number; ratePercent: number; capped: boolean } {
  if (!setup.plan) return { net: 0, flatBonus: 0, ratePercent: 0, capped: false }
  const calc = calculateCommissionFromPlanForSale({ plan: setup.plan, commissionableAmount: price, periodSits: sits, periodClosingRatePct: closeRatePct, overridePercentage: setup.overridePercentage })
  const raw = new Map([[poolKey(ME, 'sales_rep'), calc.countsTowardPoolCap ? calc.totalAmount : 0]])
  if (found) {
    for (const line of withDerivedSelfGen([], { creditUserId: ME, conflictWithSetter: false }, setup.selfGenRatePercent)) raw.set(poolKey(ME, line.role), resolveAdditiveParticipantAmount(line, price).amount)
  }
  let net = 0
  const pool = scaleCommissionsToPool(raw, commissionPoolCap(price))
  pool.scaled.forEach((v) => (net += v))
  return { net: roundMoney(net), flatBonus: calc.volumeBonusFlat, ratePercent: calc.effectiveRate, capped: pool.enforced }
}

export type PayPart = { text: string; /** A month, except hourly pay on its own (a week). */ amount: number }
export type PayCalcResult = {
  monthly: number
  yearly: number
  /** Set when hours are the only pay: the week's pay, which is what the hours multiply out to. */
  weekly: number | null
  perJob: number
  perFoundJob: number
  /** Each thing that pays, with what it adds. One part = `text` explains the big number by itself. */
  parts: PayPart[]
  /** "7% a job", "$400 a job", "4% + $150 a job". Blank when the plan pays nothing per job. */
  rate: string
  /** What finding the job adds: "+6%, $990 each" (dollars alone when the job's pool cap cuts it). */
  foundAdds: string
}

const dollars = (n: number) => formatMoney(n, { whole: Number.isInteger(n) })
export const unitWord = (unitType: string, n: number): string => {
  const label = formatCompPlanUnitShortLabel(unitType)
  return unitType === 'kw' ? label : unitType === 'linear_foot' ? (n === 1 ? 'linear foot' : 'linear feet') : `${label.toLowerCase()}${n === 1 ? '' : 's'}`
}
export const jobWord = (n: number) => (n === 1 ? 'job' : 'jobs')

export function calculatePay(setup: PayCalcSetup, inputs: PayCalcInputs): PayCalcResult {
  const asks = asksFor(setup)
  const jobs = asks.jobs ? inputs.jobs : 0
  const found = asks.found ? (asks.jobs ? Math.min(inputs.found, jobs) : inputs.found) : 0
  const closeRate = setup.side === 'closer' ? closingRatePct(jobs, inputs.sits) : null
  const plain = payForOneJob(setup, inputs.price, false, inputs.sits, closeRate)
  const mine = payForOneJob(setup, inputs.price, asks.found, inputs.sits, closeRate)
  const parts: PayPart[] = []

  if (asks.perSale) {
    const words: string[] = []
    if (jobs - found > 0 || found === 0) words.push(`${jobs - found} ${jobWord(jobs - found)} × ${dollars(plain.net)}`)
    if (found > 0) words.push(`${found} ${jobs === found ? `${jobWord(found)} ` : ''}you found × ${dollars(mine.net)}`)
    // Payroll pays a flat tier bonus once a month, on one job, outside the pool cap.
    const bonus = jobs > 0 ? plain.flatBonus : 0
    if (bonus > 0) words.push(`${dollars(bonus)} bonus`)
    parts.push({ text: words.join(' + '), amount: roundMoney((jobs - found) * plain.net + found * mine.net + bonus) })
  } else if (found > 0) {
    parts.push({ text: `${found} ${jobWord(found)} you found × ${dollars(mine.net)}`, amount: roundMoney(found * mine.net) })
  }
  for (const { unitType, rate } of setup.plan ? unitRates(setup.plan) : []) {
    const count = unitType === 'sale' ? jobs : unitType === 'sit' ? inputs.sits : inputs.units[unitType] ?? 0
    parts.push({ text: `${count} ${unitWord(unitType, count)} × ${dollars(rate)}`, amount: roundMoney(count * rate) })
  }
  const perMonth = roundMoney(parts.reduce((sum, p) => sum + p.amount, 0))
  let perWeek = 0
  const hoursOnly = asks.hours && parts.length === 0
  if (asks.hours) {
    const split = splitOvertime(inputs.hours * 3600, setup.overtimeAfterHours)
    const rate = setup.hourlyRate as number
    const pay = computeHourlyEarnings({ ...split, hourlyRate: rate })
    perWeek = pay.total
    const perHoursWord = `${split.regularHours} ${split.regularHours === 1 ? 'hour' : 'hours'}${hoursOnly ? '' : ' a week'}`
    const shown = (amount: number) => (hoursOnly ? amount : roundMoney(amount * WEEKS_PER_MONTH))
    parts.push({ text: `${perHoursWord} × ${dollars(rate)}`, amount: shown(pay.regularEarnings) })
    if (split.overtimeHours > 0) parts.push({ text: `${roundMoney(split.overtimeHours)} overtime × ${dollars(roundMoney(pay.overtimeEarnings / split.overtimeHours))}`, amount: shown(pay.overtimeEarnings) })
  }
  const extra = roundMoney(mine.net - plain.net)
  const flat = setup.plan?.plan_type === 'hybrid' ? sumHybridSaleComponents(setup.plan.hybrid_components).flatPerJob : 0
  const percent = `${plain.ratePercent}%`
  return {
    monthly: roundMoney(perMonth + perWeek * WEEKS_PER_MONTH),
    yearly: roundMoney(perMonth * 12 + perWeek * 52),
    weekly: hoursOnly ? perWeek : null,
    perJob: plain.net,
    perFoundJob: mine.net,
    parts,
    rate: !asks.perSale ? '' : `${plain.capped || !(percentPays(setup) && plain.ratePercent > 0) ? dollars(plain.net) : flat > 0 ? `${percent} + ${dollars(flat)}` : percent} a job`,
    foundAdds: `${mine.capped ? '+' : `+${setup.selfGenRatePercent}%, `}${dollars(extra)} each`,
  }
}

/** The same inputs with the counted thing set to `n`. The jobs they find themselves stay as set, up to `n`. */
export function withCount(inputs: PayCalcInputs, driver: Driver, n: number): PayCalcInputs {
  if (driver.kind === 'jobs') return { ...inputs, jobs: n, found: Math.min(inputs.found, n) }
  if (driver.kind === 'unit') return { ...inputs, units: { ...inputs.units, [driver.unitType]: n } }
  return { ...inputs, [driver.kind]: n }
}

/** Backwards: the smallest whole count whose pay (from `calculatePay`, the same function) reaches the goal. null = out of reach. */
export function countForGoal(setup: PayCalcSetup, inputs: PayCalcInputs, goal: number): number | null {
  const { driver } = asksFor(setup)
  if (!driver) return null
  const max = driver.kind === 'unit' ? PAY_CALC_MAX.units : PAY_CALC_MAX[driver.kind]
  for (let n = 0; n <= max; n++) if (calculatePay(setup, withCount(inputs, driver, n)).monthly >= goal) return n
  return null
}

export type TierStatus = { now: string; next: string | null }

/** Which bonus tier the inputs reach, and what the next one takes, in plain words. One entry per measure the plan uses. */
export function tierStatuses(setup: PayCalcSetup, inputs: PayCalcInputs): TierStatus[] {
  const tiers = liveTiers(setup)
  const bonus = (t: VolumeBonusRow) => (t.bonus_type === 'flat' ? `${dollars(Number(t.bonus_value))} once a month` : `+${Number(t.bonus_value)}% on every job`)
  return (['closing_rate', 'sits'] as const).flatMap((metric): TierStatus[] => {
    const mine = tiers.filter((t) => volumeBonusTierMetric(t.tier_metric) === metric).sort((a, b) => Number(a.min_volume) - Number(b.min_volume))
    if (mine.length === 0) return []
    const rate = closingRatePct(inputs.jobs, inputs.sits)
    const value = metric === 'sits' ? inputs.sits : rate
    const reached = value === null ? [] : mine.filter((t) => value >= (Number(t.min_volume) || 0) && (t.max_volume == null || value <= Number(t.max_volume)))
    const next = mine.find((t) => (Number(t.min_volume) || 0) > (value ?? -1))
    const at = metric === 'sits' ? `${inputs.sits} ${inputs.sits === 1 ? 'sit' : 'sits'}` : rate === null ? 'Add your sits to see your close rate' : `You close ${rate}%`
    let nextText: string | null = null
    if (next) {
      const min = Number(next.min_volume) || 0
      if (metric === 'sits') {
        const more = Math.ceil(min - inputs.sits)
        nextText = `Sit ${more} more: ${bonus(next)}`
      } else if (rate === null) nextText = `Close ${min}%: ${bonus(next)}`
      else {
        let need = inputs.jobs + 1
        while (need <= inputs.sits && (closingRatePct(need, inputs.sits) ?? 0) < min) need++
        const more = need - inputs.jobs
        nextText = need > inputs.sits ? `Close ${min}%: ${bonus(next)}` : `Close ${more} more: ${bonus(next)}`
      }
    }
    return [{ now: `${at}${reached.length ? `: ${reached.map(bonus).join(' and ')}` : value === null ? '' : ': no bonus yet'}`, next: nextText }]
  })
}
