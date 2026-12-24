/**
 * The signed contract(s) behind a production job, for the job sheets.
 *
 * Contract signing already copies part of the contract onto the job — scope checkboxes into
 * `projects.scope_of_work`, notes into `production_jobs.internal_notes`, exclusions into
 * `special_instructions` — but only when it creates a NEW project, and never `roofing_material` or
 * `additional_products`. So on 26-0046 the product ("IKO Harvard Slate") and the solar detach
 * ("Remove/Re-Install 46 Solar Panels") existed only on the contract, and ops retyped them.
 *
 * Found by the job's resolved proposal first (signing stamps `accepted_proposal_id` from
 * `contract.proposal_id`), then its resolved opportunity. Only `completed` contracts count —
 * pending ones were never signed and voided ones were replaced.
 *
 * The job page (`app/ops/jobs/[id]/JobView.tsx`) reads its agreement link and Financials contract through
 * `findJobSaleContracts` below — the same rule. Do not add another job → contract lookup; extend this one.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { contractShingleFieldLabel, contractShingleLabel } from '@/lib/contracts/terms'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { SIGNED_AGREEMENT_COLUMNS, type SignedAgreementRow } from '@/lib/contracts/signed-agreements'

export type JobSignedContract = {
  id: string
  /** The name it went out under (lib/contracts/agreement-names.ts), set by the job sheet loader. */
  agreementName?: string
  signedAt: string | null
  agreementType: string | null
  pdfUrl: string | null
  /** The one "Shingle & color" value (`contractShingleLabel`): the color field, else the legacy product text. */
  shingle: string | null
  /** "Shingle & color" when a roof is in the scope, else "Product & color" (`contractShingleFieldLabel`). */
  shingleLabel: string
  scopeOther: string | null
  additionalProducts: string | null
  exclusions: string | null
  /** Reference only — reps put payment/insurance terms here, so it never prints on a sheet. */
  notes: string | null
}

const CONTRACT_COLUMN_LIST = [
  'id', 'customer_signed_at', 'created_at', 'agreement_type', 'pdf_url', 'roofing_material', 'scope_roof_replacement', 'scope_roof_repair', 'scope_other', 'additional_products', 'exclusions', 'notes',
]

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** "N/A" on a siding job's material line is the rep skipping the box, not a product. */
const PLACEHOLDER = /^(n\/?a|none|-+|tbd)$/i

function meaningful(value: unknown): string | null {
  const v = clean(value)
  return v && !PLACEHOLDER.test(v) ? v : null
}

/**
 * Removes dollar figures. The crew sheet carries no pricing and the supplier has no business
 * seeing it, but reps write prices into free-text fields ("Adding gutters - $1,395.20").
 */
export function stripDollarAmounts(text: string): string {
  return text
    .replace(/\s*[-–—:]?\s*\$\s?[\d,]+(?:\.\d{1,2})?/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

function toContract(row: Record<string, any>): JobSignedContract {
  return {
    id: row.id,
    signedAt: row.customer_signed_at ?? row.created_at ?? null,
    agreementType: clean(row.agreement_type),
    pdfUrl: clean(row.pdf_url),
    shingle: meaningful(contractShingleLabel(row)),
    shingleLabel: contractShingleFieldLabel(row),
    scopeOther: meaningful(row.scope_other),
    additionalProducts: meaningful(row.additional_products),
    exclusions: meaningful(row.exclusions),
    notes: clean(row.notes),
  }
}

export type JobContractAnchors = { proposalId: string | null; opportunityId: string | null }

/**
 * THE rule for "which signed contracts belong to this job": the job's resolved proposal first, then its resolved
 * opportunity (`resolveJobProposalId` / `resolveJobOpportunityId` in lib/job-sold-scope.ts), org-scoped, `completed`
 * only (pending = never signed, voided = replaced). This query never matches contracts by address (two deals at one address,
 * 26-0015/26-0051 and 26-0040/26-0049, made the old address lookups show the other deal's contract), BUT the opportunity it
 * is given may itself come from `resolveJobOpportunityId`'s last-resort address leg, which can be another customer's deal:
 * a caller that exposes the result outside the job page must check that deal's customer (the AI connector's get_job_summary
 * does). Oldest first.
 * Returns null when a read failed (callers decide whether that means "none").
 */
async function loadJobContractRows(
  admin: SupabaseClient,
  orgId: string,
  ids: JobContractAnchors,
  columns: string[],
  agreementTypes?: readonly string[]
): Promise<Record<string, any>[] | null> {
  const attempts: [string, string][] = []
  if (ids.proposalId) attempts.push(['proposal_id', ids.proposalId])
  if (ids.opportunityId) attempts.push(['opportunity_id', ids.opportunityId])

  for (const [column, value] of attempts) {
    const query = (cols: string) => {
      let q = admin
        .from('order_form_contracts')
        .select(cols)
        .eq('org_id', orgId)
        .eq(column, value)
        .eq('status', 'completed')
      // Filtered in the query, so a proposal that only carries a contingency does not stop the search before the opportunity.
      if (agreementTypes) q = q.in('agreement_type', [...agreementTypes])
      return q.order('created_at', { ascending: true })
    }
    let { data, error } = await query(columns.join(', '))
    if (error) {
      // A column a pending migration adds (roof_color) may be missing: retry without the optional ones.
      const required = columns.filter((c) => !OPTIONAL_COLUMNS.has(c))
      if (required.length !== columns.length) ({ data, error } = await query(required.join(', ')))
    }
    if (error) {
      console.error('[Job contract] lookup failed:', error)
      return null
    }
    if (data && data.length > 0) return data as unknown as Record<string, any>[]
  }
  return []
}

// roof_color arrives with migration 202611230060; until it is applied the lookup falls back to the other columns.
const OPTIONAL_COLUMNS = new Set(['roof_color'])
const CONTRACT_COLUMNS = [...CONTRACT_COLUMN_LIST, 'roof_color']

export async function findJobSignedContracts(
  admin: SupabaseClient,
  orgId: string,
  ids: JobContractAnchors
): Promise<JobSignedContract[]> {
  return ((await loadJobContractRows(admin, orgId, ids, CONTRACT_COLUMNS)) ?? []).map(toContract)
}

/**
 * The job's signed agreements (every type) with signer, rep and PDF columns, by the same rule as
 * {@link findJobSignedContracts}. For readers that list agreements (the AI connector's get_job_summary); the caller checks
 * the person (`resolveSignedDocBarred`) before calling and drops `project_cost` for people who may not see job money.
 * Null when the read failed.
 */
export async function findJobSignedAgreementRows(
  admin: SupabaseClient,
  orgId: string,
  ids: JobContractAnchors
): Promise<SignedAgreementRow[] | null> {
  return (await loadJobContractRows(admin, orgId, ids, SIGNED_AGREEMENT_COLUMNS)) as SignedAgreementRow[] | null
}

/** A signed sale agreement with its money — server side only; never hand this to a sheet or a field role. */
export type JobSaleContract = {
  id: string
  createdAt: string
  agreementType: string | null
  status: 'completed'
  pdfUrl: string | null
  projectCost: number | null
  paymentMethod: string | null
}

/**
 * The job's signed SALE agreements (installation / repair), oldest first, by the same rule as
 * {@link findJobSignedContracts}. Used by the job page for the "View Installation Agreement" link and the
 * Financials / change-order contract. Money columns live here, not on `JobSignedContract`, because that type
 * goes to the ops sheet editor.
 */
export async function findJobSaleContracts(
  admin: SupabaseClient,
  orgId: string,
  ids: JobContractAnchors
): Promise<JobSaleContract[]> {
  const rows = await loadJobContractRows(
    admin,
    orgId,
    ids,
    ['id', 'created_at', 'agreement_type', 'pdf_url', 'project_cost', 'payment_method'],
    SALE_AGREEMENT_TYPES
  )
  return (rows ?? [])
    .map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      agreementType: clean(r.agreement_type),
      status: 'completed' as const,
      pdfUrl: clean(r.pdf_url),
      projectCost: r.project_cost == null || r.project_cost === '' ? null : Number(r.project_cost),
      paymentMethod: clean(r.payment_method),
    }))
}

/**
 * The running contract total a page shows and a new change order builds on: the latest change order's total, else the
 * job's `sale_amount` (the commission base, written only by lib/job-commission-base.ts), else the signed sale agreements
 * summed. `sale_amount` comes BEFORE the agreements: a split deal can have lost one of its agreements (26-0040: sale
 * $14,457.84, agreements $9,457.84), and seeding a change order from the lower sum would make the next base sync drop
 * the commission base (a clawback on a paid job).
 */
export function jobContractSeedTotal(input: {
  latestChangeOrderTotal: number | null | undefined
  saleAmount: number | string | null | undefined
  saleContracts: Pick<JobSaleContract, 'projectCost'>[]
}): number {
  if (input.latestChangeOrderTotal != null) return Number(input.latestChangeOrderTotal)
  const sale = Number(input.saleAmount)
  if (input.saleAmount != null && Number.isFinite(sale) && sale > 0) return sale
  return jobSaleContractsTotal(input.saleContracts) ?? 0
}

/** All signed sale agreements together (a split cash/finance deal signs two); null when none carries a price. */
export function jobSaleContractsTotal(contracts: Pick<JobSaleContract, 'projectCost'>[]): number | null {
  if (!contracts.some((c) => c.projectCost != null)) return null
  return Math.round(contracts.reduce((sum, c) => sum + (c.projectCost ?? 0), 0) * 100) / 100
}

function distinct(values: (string | null)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const v of values) {
    if (!v) continue
    const key = v.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(v)
  }
  return out
}

/** The product line as the customer signed for it. Joined when a split deal has two contracts. */
export function contractProductText(contracts: JobSignedContract[]): string | null {
  const parts = distinct(contracts.map((c) => c.shingle))
  return parts.length > 0 ? parts.join('\n') : null
}

/**
 * THE "materials & products" value: ops' run-sheet edit, else the project review, else the project
 * product summary, else the signed contract (the contract only fills a blank — ops' later product
 * notes are usually more specific). The run sheet, supplier sheet and job materials brief all use this.
 */
export function resolveMaterialsAndProducts(input: {
  override?: string | null
  review?: string | null
  productSummary?: string | null
  contractText?: string | null
}): string | null {
  const pick = (v: string | null | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  return pick(input.override) ?? pick(input.review) ?? pick(input.productSummary) ?? pick(input.contractText)
}

/**
 * The contract's "additional products", as add-on lines. Skipped only when the whole text is
 * already named by a sold proposal adder ("Gutters" vs the "Seamless Gutters" adder), so the crew
 * isn't told twice. Never skipped because an adder merely appears inside a longer entry: in
 * "Seamless Gutters, Remove/Re-Install 46 Solar Panels" the solar detach is still work to do.
 */
export function contractAddOnLines(contracts: JobSignedContract[], adderNames: string[]): string[] {
  const adders = adderNames.map((n) => n.toLowerCase().trim()).filter(Boolean)
  const lines: string[] = []
  for (const text of distinct(contracts.map((c) => c.additionalProducts))) {
    const body = stripDollarAmounts(text)
    if (!body) continue
    const lower = body.toLowerCase()
    if (adders.some((a) => a.includes(lower))) continue
    lines.push(body)
  }
  return lines
}
