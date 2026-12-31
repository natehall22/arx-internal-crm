/**
 * The plans a company can be on (owner 2026-12-28): Essentials or Growth, plus the Door-to-door add-on on either. THE one definition.
 * A preset only FILLS IN the company's entitlements (lib/org-features.ts); nothing reads a plan name to decide access, and nothing
 * stores one: the plan shown for a company is worked out from its switches. No prices here (none anywhere in the code).
 *
 * Every feature key is in exactly one list below (test-locked, lib/__tests__/plan-presets.test.ts), so a new key must be put in a plan
 * or named as outside the plans before it ships. Client-safe, pure.
 */
import type { IndustryProfileId } from '@/lib/industry-profiles'
import { featureRequires, ORG_FEATURE_KEYS, resolveOrgFeatures, type OrgFeature, type OrgFeatures } from '@/lib/org-features'

export type PlanId = 'essentials' | 'growth'
export type PlanChoice = { plan: PlanId; doorToDoor: boolean }

export const PLAN_LABELS: Record<PlanId, string> = { essentials: 'Essentials', growth: 'Growth' }
export const DOOR_TO_DOOR_LABEL = 'Door-to-door'

/** In both plans. (Customers, leads, quotes, signing, schedule, photos, invoices and basic reports have no switch: everyone has them.) */
export const ESSENTIALS_FEATURES: readonly OrgFeature[] = [
  'quoteApproval', 'onlinePayments', 'servicePlans', 'customerPortal', 'customerMessages', 'reminders', 'quickbooks', 'aiConnector', 'aiConnectorWrites', 'materialOrdering',
]
/** Growth adds these, for every business type. In the plan = the company MAY use it; what is on to start is its business type's (lib/industry-profiles.ts). */
export const GROWTH_FEATURES: readonly OrgFeature[] = ['payroll', 'timeTracking', 'hourlyBilling', 'jobCosts', 'inventory', 'equipment', 'fullReports', 'tradePapers', 'tradeBills', 'projectTools', 'fundingPlan']
/**
 * Growth allows these without ever switching one on or off (owner, 2026-12-29): on to start for a new home builder, off for everyone
 * else, and from then on it is the owner's own switch in Settings. `applyPlanPreset` (lib/support/plans.ts) holds an existing company to it.
 */
export const OWNER_SWITCHED: readonly OrgFeature[] = ['tradeBills', 'projectTools', 'fundingPlan']
/** The Door-to-door add-on. */
export const DOOR_TO_DOOR_FEATURES: readonly OrgFeature[] = ['canvassing', 'canvassRoofAge', 'canvassSolar', 'canvassWeather', 'stormAlerts', 'incentives', 'softWash']
/**
 * Measuring and pricing tools in both plans, for the trades they fit. The ones that fit are turned on; the others are left as they
 * are, never taken away (a landscaper who also does gutters keeps the gutter tool).
 */
export const TRADE_FEATURES: Readonly<Partial<Record<OrgFeature, readonly IndustryProfileId[]>>> = {
  roofMeasure: ['roofing'],
  squaresPricing: ['roofing'],
  gutterMeasure: ['roofing', 'exterior_cleaning'],
  areaMeasure: ['lawn_landscape', 'exterior_cleaning'],
}
/** Decided per company, whatever the plan: a preset never touches them. */
export const OUTSIDE_PLANS: readonly OrgFeature[] = ['aiInsights', 'texting', 'masterInvoices', 'insurance', 'aiTasks', 'lateRolls']

export function isPlanId(v: unknown): v is PlanId {
  return v === 'essentials' || v === 'growth'
}

/** Pure: what the choice says about each feature. A key left out = this choice does not decide it. */
export function planFeatures(choice: PlanChoice, profile: IndustryProfileId): Partial<OrgFeatures> {
  const out: Partial<OrgFeatures> = {}
  for (const k of ESSENTIALS_FEATURES) out[k] = true
  for (const k of GROWTH_FEATURES) out[k] = choice.plan === 'growth'
  for (const k of DOOR_TO_DOOR_FEATURES) out[k] = choice.doorToDoor
  for (const [k, fits] of Object.entries(TRADE_FEATURES)) if (fits.includes(profile)) out[k as OrgFeature] = true
  return out
}

export type PlanChanges = { add: OrgFeature[]; remove: OrgFeature[] }

/** Pure: what would be added to and taken out of the company's plan, in screen order. */
export function planChanges(current: OrgFeatures, choice: PlanChoice, profile: IndustryProfileId): PlanChanges {
  const want = planFeatures(choice, profile)
  return {
    add: ORG_FEATURE_KEYS.filter((k) => want[k] === true && !current[k]),
    remove: ORG_FEATURE_KEYS.filter((k) => want[k] === false && current[k]),
  }
}

/** What decides a company's switches besides its plan: its own saved switches and its business type. */
export type CompanySwitches = { profile: IndustryProfileId; features: Record<string, unknown> }

/** Pure: which parts are really on for a company with this plan (every key answered). */
export function partsOn(company: CompanySwitches, plan: OrgFeatures): OrgFeatures {
  return resolveOrgFeatures({ profile: { id: company.profile }, features: company.features }, plan)
}

/**
 * Pure: the owner-switched parts (above) that are off today and must be written down as off when this plan is saved, because the plan would
 * bring them on: now, or later when the owner turns on the part they need (a builder's Funding plan behind Project tools).
 */
export function keptOff(company: CompanySwitches, current: OrgFeatures, choice: PlanChoice): OrgFeature[] {
  const next = { ...current, ...planFeatures(choice, company.profile) }
  const [before, after] = [partsOn(company, current), partsOn(company, next)]
  return OWNER_SWITCHED.filter((k) => {
    if (before[k]) return false
    if (after[k]) return true
    const needs = featureRequires(k)
    // Only a part this plan newly allows: one it had already follows the part it needs, as before.
    return !!needs && !current[k] && next[k] && partsOn({ ...company, features: { ...company.features, [needs]: true } }, { ...next, [needs]: true })[k]
  })
}

/** Pure: the choice the company's switches already match exactly, or null (switches set one by one). */
export function currentPlan(current: OrgFeatures, profile: IndustryProfileId): PlanChoice | null {
  for (const plan of ['essentials', 'growth'] as const) {
    for (const doorToDoor of [false, true]) {
      const c = planChanges(current, { plan, doorToDoor }, profile)
      if (c.add.length === 0 && c.remove.length === 0) return { plan, doorToDoor }
    }
  }
  return null
}

export function planLabel(choice: PlanChoice): string {
  return PLAN_LABELS[choice.plan] + (choice.doorToDoor ? ` + ${DOOR_TO_DOOR_LABEL}` : '')
}

const BACK_ON = ' If the plan comes back later, the owner has to turn it on again in Settings.'
/** What to settle with the company before a feature is taken away. Nothing is deleted either way; these are things people were in the middle of. */
const BEFORE_REMOVING: Partial<Record<OrgFeature, string>> = {
  payroll: 'Payroll: approve and pay the open pay week first. Commissions keep being worked out, but nobody can see or approve them until this is back on.',
  timeTracking: 'Time clock: have everyone clock out first. A clock left running is stopped by the morning check and waits for its finish time.',
  hourlyBilling: 'Hourly billing: bill the hours that are waiting first.',
  jobCosts: 'Purchase orders: orders already sent stay on record, but nobody can receive them or add a bill until this is back on. Supplier bills goes off with it.',
  projectTools: 'Project tools: budgets, selections, the job schedule and the daily log disappear from the jobs. They are kept.' + BACK_ON,
  fundingPlan: 'Funding plan: check for draws that are asked for and not paid yet. The plans are kept, and invoices already made stay.' + BACK_ON,
  tradeBills: 'Supplier bills: due dates, holds and recorded payments disappear from the jobs and Today. They are kept.' + BACK_ON,
  fullReports: 'Reports: emailed and saved reports stop. They are kept.',
  incentives: 'Contests: finish the running contests first. Their results are kept.',
  canvassing: 'Door knocking: reps lose the map on the web and in the iPhone app. Pins are kept.',  // roofing-ok: platform staff only, about the door-knocking part itself
}

/** `on` = what the company has on now: an owner-switched part that is off already loses nothing, so nothing is said about it. */
export function planWarnings(remove: readonly OrgFeature[], on?: OrgFeatures): string[] {
  return remove.filter((k) => !on || on[k] || !OWNER_SWITCHED.includes(k)).flatMap((k) => BEFORE_REMOVING[k] ?? [])
}

