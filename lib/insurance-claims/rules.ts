/**
 * Insurance claims: the rules (pure, client-safe). Stage words, the next step and due date of each stage (owner defaults, a person's own
 * step for the current stage), what the carrier and the homeowner each still owe, the mortgage-company check, the depreciation package
 * follow-up, and the plain words a homeowner sees. Server reads and writes live in lib/insurance-claims/db.ts.
 *
 * Gated everywhere by the `insurance` feature switch (lib/org-features.ts). Nothing here changes the claim fields that already exist
 * (insurance_stage, acv_amount, depreciation_amount, supplement_amount, claim_number, insurance_company): it adds beside them.
 *
 * MONEY RULE: invoices made from a claim are BILLING of the contract (like a deposit or final invoice). The sale amount, the commission
 * base and "paid in full" are never read from or written by anything in this folder.
 */
import type { InsuranceStage } from '@/lib/types/database'
import { addDaysYmd, daysBetweenYmd } from '@/lib/payroll-week-schedule'

export const INSURANCE_CLAIMS_SETTINGS_KEY = 'insuranceClaims'

/** The lifecycle in the order a claim usually moves (the stage list on the job page is the same list). */
export const CLAIM_STAGES: readonly InsuranceStage[] = [
  'contingency_signed',
  'claim_filed',
  'claim_approved',
  'acv_received',
  'job_complete',
  'depreciation_filed',
  'depreciation_received',
  'supplements_filed',
  'fully_collected',
]

export const CLAIM_STAGE_LABELS: Record<InsuranceStage, string> = {
  contingency_signed: 'Contingency signed',
  claim_filed: 'Claim filed', // roofing-ok: insurance-gated
  claim_approved: 'Claim approved', // roofing-ok: insurance-gated
  acv_received: 'ACV received',
  job_complete: 'Job complete',
  depreciation_filed: 'Depreciation filed',
  depreciation_received: 'Depreciation received',
  supplements_filed: 'Supplements filed',
  fully_collected: 'Fully collected',
}

export function isClaimStage(v: unknown): v is InsuranceStage {
  return typeof v === 'string' && (CLAIM_STAGES as readonly string[]).includes(v)
}

/** A claim in one of these stages is finished: no next step, no reminders. */
export const CLOSED_STAGES: readonly InsuranceStage[] = ['fully_collected']

// ── Next step per stage (owner-configurable defaults) ───────────────────────────────────────────────────────────────

export type StepRule = { step: string; days: number }

export const STEP_TEXT_MAX = 120
export const STEP_DAYS_MAX = 90
export const PACKAGE_REMINDER_DAYS_MAX = 60
export const DEFAULT_PACKAGE_REMINDER_DAYS = 7

/**
 * The starting next step of every stage and how many days it may take (counted from the day the claim entered the stage).
 * 0 days = no next step for that stage. An owner changes any of these in Settings; this is only the starting list.
 */
export const DEFAULT_STEP_RULES: Readonly<Record<InsuranceStage, StepRule>> = Object.freeze({
  contingency_signed: { step: 'File the claim with the carrier', days: 2 }, // roofing-ok: insurance-gated
  claim_filed: { step: 'No word from the carrier? Call them', days: 7 },
  claim_approved: { step: 'Collect the ACV check', days: 7 },
  acv_received: { step: 'Get the job scheduled', days: 7 },
  job_complete: { step: 'Send the depreciation package to the carrier', days: 3 },
  depreciation_filed: { step: 'No word from the carrier? Call them', days: 7 },
  depreciation_received: { step: 'Check for supplements and the final balance', days: 7 },
  supplements_filed: { step: 'Follow up with the carrier on the supplement', days: 7 },
  fully_collected: { step: '', days: 0 },
})

export type InsuranceClaimSettings = {
  /** Show next steps and due dates, and list overdue claims in Needs you and the morning email. */
  nextSteps: boolean
  steps: Record<InsuranceStage, StepRule>
  /** Days between "follow up with the carrier" reminders once the depreciation package is sent (0 = no reminders). */
  packageReminderDays: number
  /** The homeowner sees their claim's stage on their job in the customer portal. */
  portalShowClaim: boolean
  /** The depreciation package can be sent from the claim card (its wording is for counsel to review before a company turns this on). */
  packageEnabled: boolean
}

export function defaultClaimSettings(): InsuranceClaimSettings {
  return {
    // Every claim feature that reaches beyond the card is OFF until an owner turns it on (a company's live claims are never nagged on deploy).
    nextSteps: false,
    steps: Object.fromEntries(CLAIM_STAGES.map((s) => [s, { ...DEFAULT_STEP_RULES[s] }])) as Record<InsuranceStage, StepRule>,
    packageReminderDays: DEFAULT_PACKAGE_REMINDER_DAYS,
    portalShowClaim: false,
    packageEnabled: false,
  }
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

function cleanStep(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  return t.length <= STEP_TEXT_MAX ? t : null
}

/** Stored settings (any junk) → a full, valid object. Anything bad falls back to its default. */
export function readClaimSettings(stored: unknown): InsuranceClaimSettings {
  const s = asObject(stored)
  const d = defaultClaimSettings()
  const stepsIn = asObject(s.steps)
  for (const stage of CLAIM_STAGES) {
    const r = asObject(stepsIn[stage])
    const days = isInt(r.days) && r.days >= 0 && r.days <= STEP_DAYS_MAX ? r.days : d.steps[stage].days
    const step = cleanStep(r.step)
    d.steps[stage] = { step: step ?? d.steps[stage].step, days }
  }
  return {
    nextSteps: typeof s.nextSteps === 'boolean' ? s.nextSteps : d.nextSteps,
    steps: d.steps,
    packageReminderDays: isInt(s.packageReminderDays) && s.packageReminderDays >= 0 && s.packageReminderDays <= PACKAGE_REMINDER_DAYS_MAX ? s.packageReminderDays : d.packageReminderDays,
    portalShowClaim: typeof s.portalShowClaim === 'boolean' ? s.portalShowClaim : d.portalShowClaim,
    packageEnabled: typeof s.packageEnabled === 'boolean' ? s.packageEnabled : d.packageEnabled,
  }
}

/** A save from Settings → the object to merge at path ['insuranceClaims'], or a plain-words refusal. Unknown keys are refused. */
export function parseClaimSettingsPatch(body: unknown): { set: Record<string, unknown> } | { error: string } {
  const b = asObject(body)
  const set: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(b)) {
    if (k === 'nextSteps' || k === 'portalShowClaim' || k === 'packageEnabled') {
      if (typeof v !== 'boolean') return { error: 'Use on or off' }
      set[k] = v
    } else if (k === 'packageReminderDays') {
      if (!isInt(v) || v < 0 || v > PACKAGE_REMINDER_DAYS_MAX) return { error: `Reminders: 0 to ${PACKAGE_REMINDER_DAYS_MAX} days (0 turns them off)` }
      set[k] = v
    } else if (k === 'steps') {
      const stepsIn = asObject(v)
      const out: Record<string, StepRule> = {}
      for (const [stage, raw] of Object.entries(stepsIn)) {
        if (!isClaimStage(stage)) return { error: `Unknown stage: ${stage}` }
        const r = asObject(raw)
        const days = r.days
        if (!isInt(days) || days < 0 || days > STEP_DAYS_MAX) return { error: `${CLAIM_STAGE_LABELS[stage]}: days must be 0 to ${STEP_DAYS_MAX} (0 = no next step)` }
        const step = cleanStep(r.step)
        if (step === null) return { error: `${CLAIM_STAGE_LABELS[stage]}: the next step must be ${STEP_TEXT_MAX} characters or fewer` }
        if (days > 0 && !step) return { error: `${CLAIM_STAGE_LABELS[stage]}: write the next step, or set the days to 0` }
        out[stage] = { step, days }
      }
      if (Object.keys(out).length === 0) return { error: 'Nothing to save' }
      set.steps = out
    } else return { error: `Unknown setting: ${k}` }
  }
  if (Object.keys(set).length === 0) return { error: 'Nothing to save' }
  return { set }
}

export type ManualStep = { step: string | null; dueOn: string | null; setOn: string | null }

export type NextStepState = 'overdue' | 'due_today' | 'upcoming' | 'no_date'

export type NextStep = {
  step: string
  dueOn: string | null
  source: 'manual' | 'default'
  state: NextStepState
  /** Days past due (0 when not overdue). */
  overdueDays: number
}

/**
 * The next step of a claim: pure. `enteredOn` is the company-zone day the claim entered its CURRENT stage (from the stage log).
 *
 * - A person's own step (`manual`) counts only while it was written on or after that day: a stage change retires it and the stage's
 *   default takes over (so a "call carrier Friday" written last month cannot haunt the next stage).
 * - The default step is due `days` after the stage was entered. With no known entry day nothing is invented: no default step.
 * - A finished claim (or no stage) has none.
 */
export function effectiveNextStep(i: {
  stage: InsuranceStage | null
  enteredOn: string | null
  manual: ManualStep | null
  settings: InsuranceClaimSettings
  today: string
}): NextStep | null {
  const { stage, enteredOn, manual, settings, today } = i
  if (!stage || (CLOSED_STAGES as readonly string[]).includes(stage)) return null
  const manualStep = manual?.step?.trim()
  const manualLive = !!manualStep && (!enteredOn || (!!manual?.setOn && manual.setOn >= enteredOn))
  let step: string
  let dueOn: string | null
  let source: 'manual' | 'default'
  if (manualLive && manual) {
    step = manualStep as string
    dueOn = manual.dueOn
    source = 'manual'
  } else {
    const rule = settings.steps[stage]
    if (!rule || rule.days <= 0 || !rule.step || !enteredOn) return null
    step = rule.step
    dueOn = addDaysYmd(enteredOn, rule.days)
    source = 'default'
  }
  if (!dueOn) return { step, dueOn: null, source, state: 'no_date', overdueDays: 0 }
  const late = daysBetweenYmd(dueOn, today)
  return { step, dueOn, source, state: late > 0 ? 'overdue' : late === 0 ? 'due_today' : 'upcoming', overdueDays: Math.max(0, late) }
}

// ── Depreciation package follow-up ──────────────────────────────────────────────────────────────────────────────────

/** Stages where the depreciation is already in: no more "follow up with the carrier". */
export const PACKAGE_DONE_STAGES: readonly InsuranceStage[] = ['depreciation_received', 'fully_collected']

/**
 * Is it time to follow up with the carrier about the depreciation package? From the day the package was sent (or the last time
 * someone said "I followed up"), every `everyDays` days, until the depreciation is received. `everyDays` 0 = never.
 */
export function packageFollowUpDue(i: { stage: InsuranceStage | null; sentOn: string | null; followUpOn: string | null; today: string; everyDays: number }): { due: boolean; daysSince: number } {
  if (!i.sentOn || i.everyDays <= 0) return { due: false, daysSince: 0 }
  if (i.stage && (PACKAGE_DONE_STAGES as readonly string[]).includes(i.stage)) return { due: false, daysSince: 0 }
  const last = i.followUpOn && i.followUpOn > i.sentOn ? i.followUpOn : i.sentOn
  const daysSince = Math.max(0, daysBetweenYmd(last, i.today))
  return { due: daysSince >= i.everyDays, daysSince }
}

// ── Needs-you row for one claim ─────────────────────────────────────────────────────────────────────────────────────

export type ClaimQueueReason = { kind: 'next_step' | 'package'; text: string }

/**
 * Why this claim is on the Needs-you list ([] = it is not). The text never carries a person's own typed step, a name or an address:
 * the morning email shows it. Stage words and day counts only.
 */
export function claimQueueReasons(i: { stage: InsuranceStage | null; next: NextStep | null; package: { due: boolean; daysSince: number } }): ClaimQueueReason[] {
  const out: ClaimQueueReason[] = []
  const label = i.stage ? CLAIM_STAGE_LABELS[i.stage] : 'Claim' // roofing-ok: insurance-gated
  if (i.next && (i.next.state === 'overdue' || i.next.state === 'due_today')) {
    out.push({
      kind: 'next_step',
      text: i.next.state === 'overdue' ? `${label}: next step ${i.next.overdueDays} day${i.next.overdueDays === 1 ? '' : 's'} late` : `${label}: next step due today`,
    })
  }
  if (i.package.due) out.push({ kind: 'package', text: `Depreciation package sent ${i.package.daysSince} days ago: follow up with the carrier` })
  return out
}

// ── Money follows the stages ────────────────────────────────────────────────────────────────────────────────────────

export const CLAIM_INVOICE_KINDS = ['acv', 'deductible', 'supplement', 'final'] as const
export type ClaimInvoiceKind = (typeof CLAIM_INVOICE_KINDS)[number]

export function isClaimInvoiceKind(v: unknown): v is ClaimInvoiceKind {
  return typeof v === 'string' && (CLAIM_INVOICE_KINDS as readonly string[]).includes(v)
}

export type Payer = 'carrier' | 'homeowner'

export const CLAIM_INVOICE_INFO: Record<ClaimInvoiceKind, { label: string; payer: Payer; line: string }> = {
  acv: { label: 'ACV payment', payer: 'carrier', line: 'Insurance ACV payment' }, // roofing-ok: insurance-gated
  deductible: { label: 'Deductible', payer: 'homeowner', line: 'Insurance deductible' }, // roofing-ok: insurance-gated
  supplement: { label: 'Supplement', payer: 'carrier', line: 'Insurance supplement payment' }, // roofing-ok: insurance-gated
  final: { label: 'Depreciation / final payment', payer: 'carrier', line: 'Insurance depreciation (final) payment' }, // roofing-ok: insurance-gated
}

/** The invoice line text: what it is, plus the claim number when there is one. */
export function claimInvoiceLine(kind: ClaimInvoiceKind, claimNumber: string | null | undefined): string {
  const n = (claimNumber ?? '').trim()
  return `${CLAIM_INVOICE_INFO[kind].line}${n ? ` - claim ${n.slice(0, 60)}` : ''}` // roofing-ok: insurance-gated
}

/** The stage in which each invoice is the usual next thing to make (the card highlights it; every one can be made any time). */
export function suggestedInvoiceKinds(stage: InsuranceStage | null): ClaimInvoiceKind[] {
  switch (stage) {
    case 'claim_approved':
    case 'acv_received':
      return ['acv', 'deductible']
    case 'job_complete':
    case 'depreciation_filed':
    case 'depreciation_received':
      return ['final']
    case 'supplements_filed':
      return ['supplement']
    default:
      return []
  }
}

export type ClaimInvoiceFacts = { id: string; status: string; totalCents: number; paidCents: number }

export type ClaimMoneyRow = {
  kind: ClaimInvoiceKind
  label: string
  payer: Payer
  /** What the claim says to expect (job amounts / deductible), in cents; null = not entered. */
  expectedCents: number | null
  invoice: ClaimInvoiceFacts | null
  /** Still owed on this step: a live invoice's balance, else what is expected. */
  owedCents: number
}

export type ClaimMoney = { rows: ClaimMoneyRow[]; carrierOwedCents: number; homeownerOwedCents: number }

const toCents = (dollars: number | null | undefined): number | null => (dollars == null || !Number.isFinite(Number(dollars)) ? null : Math.round(Number(dollars) * 100))

/**
 * Who owes what. Pure; the SQL view rpt_insurance_claims mirrors it (lib/__tests__/insurance-claims-rules.test.ts checks the shape).
 * A live (not void) invoice owes its total less what was applied; a step with no invoice owes what the claim expects;
 * a finished claim (fully collected) owes nothing.
 */
/** Order payments are applied in: ACV, deductible, supplement, final. A shortfall in what is left to collect lands on the LAST ones. */
export const CLAIM_PAY_ORDER: readonly ClaimInvoiceKind[] = ['acv', 'deductible', 'supplement', 'final']

export function claimMoney(i: {
  stage: InsuranceStage | null
  acvAmount: number | null
  supplementAmount: number | null
  depreciationAmount: number | null
  deductibleCents: number | null
  invoices: Partial<Record<ClaimInvoiceKind, ClaimInvoiceFacts | null>>
  /** THE collection rule (lib/job-collection.ts) says the job is paid in full (or a super admin forced it): nothing is owed. */
  paidInFull?: boolean
  /** What the job still has to collect (the same rule), cents. Payments and non-claim invoices on the job are already in it, so no step can owe more than this in total. null = unknown (no cap). */
  remainingCents?: number | null
}): ClaimMoney {
  const expected: Record<ClaimInvoiceKind, number | null> = {
    acv: toCents(i.acvAmount),
    supplement: toCents(i.supplementAmount),
    final: toCents(i.depreciationAmount),
    deductible: i.deductibleCents,
  }
  const closed = i.stage === 'fully_collected' || i.paidInFull === true
  const rows: ClaimMoneyRow[] = CLAIM_INVOICE_KINDS.map((kind) => {
    const inv = i.invoices[kind]
    const live = inv && inv.status !== 'void' ? inv : null
    const exp = expected[kind]
    const owed = closed ? 0 : live ? Math.max(0, live.totalCents - live.paidCents) : Math.max(0, exp ?? 0)
    return { kind, label: CLAIM_INVOICE_INFO[kind].label, payer: CLAIM_INVOICE_INFO[kind].payer, expectedCents: exp, invoice: live, owedCents: owed }
  })
  if (!closed && i.remainingCents != null) {
    let left = Math.max(0, i.remainingCents)
    for (const kind of CLAIM_PAY_ORDER) {
      const r = rows.find((x) => x.kind === kind)
      if (!r) continue
      r.owedCents = Math.min(r.owedCents, left)
      left -= r.owedCents
    }
  }
  const sum = (p: Payer) => rows.filter((r) => r.payer === p).reduce((n, r) => n + r.owedCents, 0)
  return { rows, carrierOwedCents: sum('carrier'), homeownerOwedCents: sum('homeowner') }
}

/** Dollars (a person typed) → cents, or null when it is not a usable amount. */
export function dollarsToCents(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v.replace(/[$,\s]/g, '')) : NaN
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100)
}

// ── Mortgage-company check (co-payable ACV check needing the lender's endorsement) ──────────────────────────────────

export const MORTGAGE_CHECK_STATUSES = ['received', 'sent_for_endorsement', 'endorsed', 'deposited'] as const
export type MortgageCheckStatus = (typeof MORTGAGE_CHECK_STATUSES)[number]

export const MORTGAGE_CHECK_LABELS: Record<MortgageCheckStatus, string> = {
  received: 'Check received',
  sent_for_endorsement: 'Sent for endorsement',
  endorsed: 'Endorsed',
  deposited: 'Deposited',
}

export function isMortgageCheckStatus(v: unknown): v is MortgageCheckStatus {
  return typeof v === 'string' && (MORTGAGE_CHECK_STATUSES as readonly string[]).includes(v)
}

// ── Words the homeowner sees (customer portal job card, customer emails) ─────────────────────────────────────────────

/** Plain stage words for the homeowner. No internal notes, no amounts, no deadlines. `next` says what usually happens next. */
export const HOMEOWNER_STAGE_WORDS: Record<InsuranceStage, { now: string; next: string }> = {
  contingency_signed: { now: 'Your claim paperwork is signed', next: 'Next, we file your claim with your insurance company.' }, // roofing-ok: insurance-gated
  claim_filed: { now: 'Your claim has been filed with your insurance company', next: 'Next, your insurance company reviews it and meets with us at your home.' }, // roofing-ok: insurance-gated
  claim_approved: { now: 'Your insurance company approved your claim', next: 'Next, we wait for their first payment, then schedule your project.' }, // roofing-ok: insurance-gated
  acv_received: { now: 'Your insurance company’s first payment has arrived', next: 'Next, we schedule your project.' }, // roofing-ok: insurance-gated
  job_complete: { now: 'Your project is complete', next: 'Next, we ask your insurance company for the remaining payment they owe on your claim.' }, // roofing-ok: insurance-gated
  depreciation_filed: { now: 'We asked your insurance company for the remaining payment', next: 'This can take a few weeks. We follow up with them for you.' }, // roofing-ok: insurance-gated
  depreciation_received: { now: 'Your insurance company’s remaining payment has arrived', next: 'We are making sure everything on your claim is paid.' }, // roofing-ok: insurance-gated
  supplements_filed: { now: 'We sent your insurance company a request for extra items', next: 'This can take a few weeks. We follow up with them for you.' }, // roofing-ok: insurance-gated
  fully_collected: { now: 'Your claim is complete', next: 'Thank you for trusting us with your project.' }, // roofing-ok: insurance-gated
}

/** What a homeowner sees when the stage is not one this list knows (data drift): neutral, says nothing about the claim itself. */
export const HOMEOWNER_NEUTRAL_WORDS: Readonly<{ now: string; next: string }> = Object.freeze({
  now: 'Your claim is in progress', // roofing-ok: insurance-gated
  next: 'We are working on it with your insurance company and will keep you posted.', // roofing-ok: insurance-gated
})

/**
 * THE one mapping from a claim stage to homeowner words (customer portal job card AND customer emails). An allow-list: only a
 * stage named in HOMEOWNER_STAGE_WORDS maps (own keys only, so "constructor" or "__proto__" never resolves); anything else gets the
 * neutral "in progress". Returns a fresh object with the two strings only, never the stage name, step text, due day, notes or amounts.
 */
export function homeownerClaimWords(stage: unknown): { now: string; next: string } {
  const hit = typeof stage === 'string' && Object.prototype.hasOwnProperty.call(HOMEOWNER_STAGE_WORDS, stage) ? HOMEOWNER_STAGE_WORDS[stage as InsuranceStage] : HOMEOWNER_NEUTRAL_WORDS
  return { now: hit.now, next: hit.next }
}

/** The two stages a homeowner can be emailed about (each is its own owner switch). */
export const CLAIM_MESSAGE_STAGES = ['acv_received', 'depreciation_filed'] as const
export type ClaimMessageStage = (typeof CLAIM_MESSAGE_STAGES)[number]

const DONE_JOB_STATUSES: readonly string[] = ['complete', 'collected']
const STAGES_BEFORE_COMPLETE: readonly InsuranceStage[] = ['contingency_signed', 'claim_filed', 'claim_approved', 'acv_received']

/**
 * Does a job still need a person to chase its claim (Needs you / morning email)? Cancelled jobs never; a collected job (paid in
 * full) never; a completed job whose stage is still before "job complete" is stale data (the stage was never moved), so no nag.
 * A completed job at job complete or later is exactly the depreciation chase and stays.
 */
export function claimNeedsAttention(status: string | null | undefined, stage: InsuranceStage | null): boolean {
  if (status === 'cancelled' || status === 'collected') return false
  if (status && DONE_JOB_STATUSES.includes(status) && stage && STAGES_BEFORE_COMPLETE.includes(stage)) return false
  return true
}

/** The portal hides claim wording on a finished job whose stage is still earlier than job complete (it would say something untrue). */
export function portalClaimVisible(status: string | null | undefined, stage: InsuranceStage | null): boolean {
  if (!stage) return false
  if (status === 'cancelled' || status === 'on_hold') return false
  if (status && DONE_JOB_STATUSES.includes(status)) {
    // A finished job: only a KNOWN stage from job complete on says something true. An unknown stage hides the card; the neutral
    // "in progress" words are for open jobs only.
    return isClaimStage(stage) && !STAGES_BEFORE_COMPLETE.includes(stage)
  }
  return true
}
