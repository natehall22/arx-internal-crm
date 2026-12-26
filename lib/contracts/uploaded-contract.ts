/**
 * A contract signed outside the CRM and uploaded on the deal counts exactly like one signed here (server only).
 *
 * It becomes an ordinary completed `order_form_contracts` row whose document is the uploaded file, then goes through the ONE
 * signing pipeline (app/api/contracts/sign `finishSignedContract`, the same call a quote approval makes): project, job, sale date,
 * commission base, owner notice. No second "won" or job writer. `signing_steps.uploaded` marks it; the steps that only make sense
 * for an e-signature (certificate, "signed from IP" note, customer email) are recorded as done, so nothing goes to the customer.
 *
 * A deal that already has a live job only gets the file: an upload never re-prices a job (or its paid commission). A cancelled job is
 * never brought back by an upload. Only `correctUploadedContract` (admins and owners) changes a recorded price, and only until money or
 * payroll has moved on it.
 *
 * Who may type the price: anyone who may sell when it is the quote's own total; any other price needs a person with money access. Until
 * then the file waits on the deal and nothing is sold.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'

import { POST as signContract } from '@/app/api/contracts/sign/route'
import { confirmSaleCredit } from '@/lib/confirm-sale-credit'
import { listContractFile, newestContractFile, type ContractFile } from '@/lib/contracts/contract-file'
import { isUnfinishedUpload, isUploadedContract, uploadedContractTax } from '@/lib/contracts/terms'
import { soldDealPin, type PinnedPlace } from '@/lib/deal-own-pin'
import { derivedUuid } from '@/lib/derived-uuid'
import { canRecordMoney } from '@/lib/financials-access'
import { recordJobChanges } from '@/lib/job-changes'
import { DEALER_FEE_COST_LINE_DESCRIPTION } from '@/lib/job-cost-ledger'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { syncJobSaleForProjectOrJob } from '@/lib/job-commission-base'
import { roundMoney } from '@/lib/money'
import { periodIsEditable } from '@/lib/payroll-periods'
import { addDaysYmd, isYmd, localInstant, weekDays } from '@/lib/payroll-week-schedule'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'
import { agreementAmountRefusal, quotePriceRefusal } from '@/lib/quotes/agreement-price'
import { MAX_SALES_TAX_PERCENT, readSalesTaxSettings } from '@/lib/sales-tax'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { newSigningTokenColumns, signingTokenOf } from '@/lib/signing-tokens'
import { orgDb } from '@/lib/supabase/org-db'
import { ymdInZone } from '@/lib/timezone'

/** The signing token is never sent to anyone; far out so a late retry still finishes. */
const TOKEN_DAYS = 3650
const DEAL_COLS =
  'id, customer_id, lead_id, owner_user_id, address_text, project_type, roof_squares, siding_squares, vents_count, layers, total_windows, windows_by_type, lat, lng, job_source, insurance_stage'
const CONTRACT_COLS = 'id, status, signing_steps, signing_finalized_at, signing_token, signing_token_enc, project_cost, proposal_id, payment_method, finance_company, pdf_url, pdf_storage_path, signing_finalize_lease_at'

type Deal = PinnedPlace & {
  id: string
  customer_id: string | null
  lead_id: string | null
  owner_user_id: string | null
  project_type: string | null
  roof_squares: number | null
  job_source: string | null
  insurance_stage: string | null
} & Record<string, unknown>
type Person = { name?: string | null; homeowner_name?: string | null; phone: string | null; email: string | null } & PinnedPlace
type ContractRow = {
  id: string
  status: string
  signing_steps: Record<string, string> | null
  signing_finalized_at: string | null
  signing_token: string | null
  signing_token_enc: string | null
  project_cost: number | string | null
  proposal_id: string | null
  payment_method: string | null
  pdf_storage_path: string | null
}
type Quote = {
  id: string
  status: string | null
  accepted_at: string | null
  total: number | string | null
  tax_amount: number | string | null
  financed_contract_total: number | string | null
  financing_program_id: string | null
  financing_lender_name: string | null
}
type Actor = Parameters<typeof agreementAmountRefusal>[2] & Parameters<typeof confirmSaleCredit>[1]['actor']

export type UploadedContractResult =
  /** `filed` = only the document was stored, no sale or money changed. `already` = this very upload was recorded before (a retry). */
  | { ok: true; projectId: string | null; jobId: string | null; jobNumber: string | null; filed?: true; already?: true; countsFrom?: string }
  /** `kept` = the file is on the deal and waits for the answer. */
  | { ok: false; status: number; error: string; code?: string; kept?: true; suggestedTax?: number }

export const PRICE_NEEDED = { status: 400, code: 'price_needed', error: 'Type the contract price from the signed contract.' } as const
const ALREADY_SIGNED = { ok: false, status: 409, code: 'already_signed', error: 'This deal already has a signed contract.' } as const
const NOT_FINISHED = {
  ok: false,
  status: 503,
  code: 'not_finished',
  error: 'The contract is saved, but the job is not ready yet. Wait two minutes and try again.',
} as const

const TAX_NEEDED = { status: 400, code: 'tax_needed', error: 'Does this price include sales tax? Choose No, or type how much tax is in it.' } as const
const OFFICE_PRICE = {
  status: 409,
  code: 'office_price',
  error: 'The contract is saved on this deal. The price is not the quote’s total, so an admin, owner or office person needs to enter it to finish the sale.',
} as const
const OFFICE_TAX = {
  status: 409,
  code: 'office_price',
  error: 'The contract is saved on this deal. Its quotes do not agree on sales tax, so an admin, owner or office person needs to finish the sale.',
} as const
const OFFICE_CREDIT = {
  status: 409,
  code: 'office_credit',
  error: 'The contract is saved on this deal. Only an owner or admin can change who gets credit, so ask one of them to finish it here.',
} as const

const isAccepted = (q: Quote) => q.status === 'accepted' || !!q.accepted_at
const isDraft = (q: Quote) => q.status === 'draft' && !isAccepted(q)
const amount = (v: unknown) => roundMoney(Number(v) || 0)
const same = (a: number, b: unknown) => amount(b) > 0 && Math.abs(a - amount(b)) <= 0.01
/** What a quote sells for: its financed total when it has one, else its total (what the agreement screen prefills). */
const quotePrice = (q: Quote) => amount(q.financed_contract_total) || amount(q.total)

/** A typed price: a positive amount in cents, or null when nothing usable was typed. */
export function cleanContractPrice(raw: unknown): number | null {
  if (typeof raw !== 'number' && typeof raw !== 'string') return null
  const n = roundMoney(Number(String(raw).replace(/[$,\s]/g, '') || NaN))
  return Number.isFinite(n) && n > 0 && n < 100_000_000 ? n : null
}

/** Same upload twice at once = the same id, so the primary key lets only one in. A voided one (cancelled job) frees the next. */
function contractIdFor(opportunityId: string, taken: ReadonlySet<string>): string {
  for (let n = 0; ; n++) {
    const id = derivedUuid(`uploaded-contract:${opportunityId}:${n}`)
    if (!taken.has(id)) return id
  }
}

async function dealSaleContracts(admin: SupabaseClient, orgId: string, opportunityId: string): Promise<ContractRow[]> {
  const { data, error } = await orgDb(admin, orgId)
    .from('order_form_contracts')
    .select(CONTRACT_COLS)
    .eq('opportunity_id', opportunityId)
    .in('agreement_type', [...SALE_AGREEMENT_TYPES])
  if (error) throw new Error(`deal contracts: ${error.message}`)
  return (data ?? []) as unknown as ContractRow[]
}

/** The deal's live quotes: the accepted ones newest first, then the rest newest first. A draft counts only when no quote was ever sent. */
async function dealQuotes(admin: SupabaseClient, orgId: string, opportunityId: string): Promise<{ accepted: Quote[]; all: Quote[] }> {
  const { data, error } = await orgDb(admin, orgId)
    .from('proposals')
    .select('id, status, accepted_at, total, tax_amount, financed_contract_total, financing_program_id, financing_lender_name, created_at')
    .eq('opportunity_id', opportunityId)
    .order('created_at', { ascending: false })
  if (error) throw new Error(`deal quotes: ${error.message}`)
  const open = ((data ?? []) as unknown as Quote[]).filter((q) => q.status !== 'declined')
  const quotes = open.some((q) => !isDraft(q)) ? open.filter((q) => !isDraft(q)) : open
  const accepted = quotes.filter(isAccepted).sort((a, b) => String(b.accepted_at ?? '').localeCompare(String(a.accepted_at ?? '')))
  return { accepted, all: [...accepted, ...quotes.filter((q) => !isAccepted(q))] }
}

const isQuotePrice = (q: Quote | null | undefined, price: number) => !!q && (same(price, q.total) || same(price, q.financed_contract_total))

/**
 * The quote behind a price and the sales tax inside it (it comes off the commission base). A price that IS a quote's total carries that
 * quote's tax, exactly like an agreement signed here (`tax` null = read from the quote), unless another live quote at the same price says
 * otherwise and neither was accepted. Any other price: no tax when none of the live quotes has any, or there is no quote and the company or
 * customer pays none; otherwise nobody can know, so it is asked.
 */
async function quoteAndTax(
  admin: SupabaseClient,
  orgId: string,
  customerId: string | null,
  quotes: Quote[],
  accepted: Quote | null,
  price: number,
  answer: unknown
): Promise<{ ok: true; quote: Quote | null; tax: number | null; asked?: true } | { ok: false; status: number; code: string; error: string; suggestedTax?: number }> {
  const at = quotes.filter((q) => isQuotePrice(q, price))
  const settled = at.some(isAccepted) ? at.filter(isAccepted) : at
  if (settled.length && settled.every((q) => amount(q.tax_amount) === amount(settled[0].tax_amount))) return { ok: true, quote: settled[0], tax: null }
  const quote = settled[0] ?? accepted
  const taxed = [accepted, ...settled, ...quotes].find((q) => q && amount(q.tax_amount) > 0)
  if (quotes.length && !taxed) return { ok: true, quote, tax: 0 }
  const near = taxed ?? null
  if (!near) {
    const db = orgDb(admin, orgId)
    const [{ data: org, error }, { data: customer, error: customerError }] = await Promise.all([
      admin.from('orgs').select('settings').eq('id', orgId).maybeSingle(),
      customerId ? db.from('customers').select('tax_exempt').eq('id', customerId).maybeSingle() : { data: null, error: null },
    ])
    if (error || customerError) throw new Error('sales tax settings could not be read')
    const settings = readSalesTaxSettings((org as { settings?: unknown } | null)?.settings)
    const charges = settings === null || (settings.enabled && settings.rates.some((r) => r.active && r.percent > 0))
    if (!charges || (customer as { tax_exempt?: boolean | null } | null)?.tax_exempt === true) return { ok: true, quote: null, tax: 0 }
  }
  const total = near ? amount(near.total) : 0
  const suggestedTax = near && total > 0 ? roundMoney((price * amount(near.tax_amount)) / total) : undefined
  const typed = answer === undefined || answer === null || String(answer).trim() === '' ? NaN : Number(String(answer).replace(/[$,\s]/g, '') || NaN)
  if (!Number.isFinite(typed)) return { ok: false, ...TAX_NEEDED, suggestedTax }
  const tax = roundMoney(typed)
  if (tax < 0 || tax > ((price - tax) * MAX_SALES_TAX_PERCENT) / 100) return { ok: false, status: 400, code: 'tax_needed', error: 'That sales tax is too high for this price. Type only the tax in dollars.', suggestedTax }
  return { ok: true, quote, tax, asked: true }
}

/** Financed only at the quote's own financed total: any other price has no known lender fee (it would become a job cost). */
const financingOf = (quote: Quote | null, price: number, jobSource: string | null) => {
  const financed = !!quote?.financing_program_id && (same(price, quote.financed_contract_total) || (!amount(quote.financed_contract_total) && same(price, quote.total)))
  return { payment_method: financed ? 'finance' : jobSource === 'insurance' ? 'insurance' : 'other', finance_company: financed ? quote?.financing_lender_name ?? null : null }
}

/**
 * The day an uploaded sale counts: the day it was signed, never in the future. Only when the pay week holding that day is itself approved
 * (its pay is frozen) does it move, to the first day of the next week that is not. An open week behind approved ones keeps its sales.
 * `at` is the moment stored as signed: dashboards and per-unit pay read it.
 */
export async function saleDayFor(admin: SupabaseClient, orgId: string, signedOn: unknown, now: Date = new Date()): Promise<{ ok: true; signedOn: string; day: string; at: Date } | { ok: false; status: number; code: string; error: string }> {
  const schedule = await loadPayWeekSchedule(admin, orgId)
  const today = ymdInZone(now, schedule.timeZone)
  const picked = signedOn === undefined || signedOn === null || signedOn === '' ? today : signedOn
  const no = (error: string) => ({ ok: false, status: 400, code: 'date_needed', error }) as const
  if (!isYmd(picked) || addDaysYmd(picked, 0) !== picked) return no('Pick the date the contract was signed.')
  if (picked > today) return no('The date signed cannot be in the future.')
  if (picked < addDaysYmd(today, -366)) return no('That date is more than a year ago. Check the year the contract was signed.')
  if (picked === today) return { ok: true, signedOn: picked, day: today, at: now }
  const { data, error } = await orgDb(admin, orgId).from('payroll_periods').select('status, cutoff_at, lock_claimed_at').neq('status', 'cancelled').order('cutoff_at', { ascending: true }).gte('cutoff_at', localInstant(addDaysYmd(picked, -14), '00:00', schedule.timeZone).toISOString()).limit(200)
  if (error) throw new Error(`pay weeks: ${error.message}`)
  const rows = (data ?? []) as Array<{ status: string; cutoff_at: string; lock_claimed_at: string | null }>
  const noon = (ymd: string) => localInstant(ymd, '12:00', schedule.timeZone)
  let day = picked
  rows.forEach((p, i) => {
    const week = weekDays(p.cutoff_at, schedule, rows[i - 1]?.cutoff_at)
    // Weeks in order: a day moved out of one approved week is judged again by the next. The cutoff instant decides its own last day.
    const holds = day >= week.start && noon(day).getTime() <= new Date(p.cutoff_at).getTime()
    if (holds && !periodIsEditable(p)) day = addDaysYmd(week.end, 1)
  })
  return day >= today ? { ok: true, signedOn: picked, day: today, at: now } : { ok: true, signedOn: picked, day, at: noon(day) }
}

/** Runs what the signing pipeline has left to do for this contract, then what the upload adds. Safe to repeat: no second job. */
async function finish(admin: SupabaseClient, orgId: string, deal: Deal, contract: ContractRow): Promise<UploadedContractResult> {
  const db = orgDb(admin, orgId)
  const token = signingTokenOf(contract)
  if (!token) return NOT_FINISHED
  const projectOf = async () =>
    (await db.from('projects').select('id, contract_pdf_path').eq('opportunity_id', deal.id).limit(1)).data?.[0] as { id: string; contract_pdf_path: string | null } | undefined
  const before =
    (await projectOf()) ??
    (deal.lead_id ? ((await db.from('projects').select('id, contract_pdf_path').eq('lead_id', deal.lead_id).is('opportunity_id', null).limit(1)).data?.[0] as { id: string; contract_pdf_path: string | null } | undefined) : undefined)
  // The pipeline credits an existing project's owner: make that the deal's confirmed closer, never whoever had the project before.
  const { data: credited } = await db.from('opportunities').select('owner_user_id').eq('id', deal.id).maybeSingle()
  const closer = (credited as { owner_user_id: string | null } | null)?.owner_user_id
  if (!closer) return { ok: false, status: 409, code: 'closer_needed', error: 'Choose who closed this deal first.' }
  if (before) {
    const { error } = await db.from('projects').update({ owner_user_id: closer }).eq('id', before.id)
    if (error) return NOT_FINISHED
  }

  // Already completed, so the route takes its recovery path: it never touches the status or the signed fields.
  const res = await signContract(
    new NextRequest('http://internal.invalid/api/contracts/sign', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, printName: 'Uploaded contract', signature: 'typed:uploaded' }),
    })
  )
  if (!res.ok) return NOT_FINISHED
  // Signed here in the same moment: that signature stands and voided this upload.
  const { data: now } = await db.from('order_form_contracts').select('status').eq('id', contract.id).maybeSingle()
  if ((now as { status?: string } | null)?.status === 'voided') return stepAside(admin, orgId, deal.id, contract)

  const project = await projectOf()
  if (!project) return NOT_FINISHED
  const { data: jobs } = await db.from('production_jobs').select('id, job_number').eq('project_id', project.id).limit(1)
  const job = (jobs as Array<{ id: string; job_number: string | null }> | null)?.[0]
  if (!job) return NOT_FINISHED

  // What the deal knows and the agreement does not: its pin and measurements (new project only: an older one keeps its own), the insurance stage (the
  // pipeline sets it only when it also makes the project).
  if (!before) {
    const { data: lead } = deal.lead_id ? await db.from('leads').select('address_text, lat, lng').eq('id', deal.lead_id).maybeSingle() : { data: null }
    const pin = await soldDealPin(deal, lead as PinnedPlace | null)
    await db
      .from('projects')
      .update({
        lat: pin?.lat ?? null,
        lng: pin?.lng ?? null,
        siding_squares: deal.siding_squares ?? null,
        vents_count: deal.vents_count ?? null,
        layers: deal.layers ?? null,
        total_windows: deal.total_windows ?? null,
        windows_by_type: deal.windows_by_type ?? null,
      })
      .eq('id', project.id)
  } else if (deal.job_source === 'insurance') {
    await db.from('production_jobs').update({ job_source: 'insurance', insurance_stage: deal.insurance_stage || 'contingency_signed' }).eq('id', job.id).is('insurance_stage', null)
  }
  if (!project.contract_pdf_path) {
    const { data: doc } = await db.from('order_form_contracts').select('pdf_storage_path, customer_signed_at').eq('id', contract.id).maybeSingle()
    const d = doc as { pdf_storage_path: string | null; customer_signed_at: string | null } | null
    if (d?.pdf_storage_path) await db.from('projects').update({ contract_pdf_path: d.pdf_storage_path, contract_uploaded_at: d.customer_signed_at }).eq('id', project.id).is('contract_pdf_path', null)
  }
  // The pipeline marks the deal won only when it makes the project.
  await db.from('opportunities').update({ status: 'won' }).eq('id', deal.id).neq('status', 'won')
  if (deal.lead_id) await db.from('leads').update({ status: 'won' }).eq('id', deal.lead_id).neq('status', 'won')
  return { ok: true, projectId: project.id, jobId: job.id, jobNumber: job.job_number }
}

/** This upload lost to a signature or an approval: whatever it had put on the shared job follows the contract that stands. */
async function stepAside(admin: SupabaseClient, orgId: string, opportunityId: string, mine: ContractRow): Promise<UploadedContractResult> {
  const db = orgDb(admin, orgId)
  const winner = (await dealSaleContracts(admin, orgId, opportunityId)).find((c) => c.status === 'completed')
  const { data: project } = await db.from('projects').select('id').eq('opportunity_id', opportunityId).limit(1).maybeSingle()
  const projectId = (project as { id: string } | null)?.id
  if (winner && projectId) {
    if (mine.proposal_id && mine.proposal_id !== winner.proposal_id) await db.from('production_jobs').update({ accepted_proposal_id: winner.proposal_id }).eq('project_id', projectId).eq('accepted_proposal_id', mine.proposal_id)
    await syncJobSaleForProjectOrJob(admin, { orgId, projectId })
  }
  return ALREADY_SIGNED
}

/** Every signed contract file on the deal follows the sale once it exists. */
async function tieFilesToSale(admin: SupabaseClient, orgId: string, opportunityId: string, projectId: string): Promise<void> {
  const db = orgDb(admin, orgId)
  const { data: deal } = await db.from('opportunities').select('customer_id').eq('id', opportunityId).maybeSingle()
  await db.from('files').update({ project_id: projectId, customer_id: (deal as { customer_id?: string | null } | null)?.customer_id ?? null }).eq('opportunity_id', opportunityId).eq('tag', 'contract').is('project_id', null)
}

async function note(admin: SupabaseClient, orgId: string, opportunityId: string, userId: string, body: string): Promise<void> {
  await orgDb(admin, orgId).from('activities').insert({ opportunity_id: opportunityId, user_id: userId, type: 'status_change', body })
}

/**
 * Record a deal's uploaded signed contract and make its job. `file` is an upload already checked (lib/contracts/contract-file.ts); null =
 * the file waiting on the deal. An answer still missing (price, tax, credit, the office) keeps the file on the deal and sells nothing.
 */
export async function recordUploadedContract(
  admin: SupabaseClient,
  orgId: string,
  actor: Actor,
  input: { opportunityId: string; file: ContractFile | null; price?: unknown; salesTax?: unknown; signedOn?: unknown; saleCredit?: unknown; /** Only add the file (a copy or another page): never a sale. */ fileOnly?: boolean }
): Promise<UploadedContractResult> {
  const db = orgDb(admin, orgId)
  const { data: dealRow, error: dealError } = await db.from('opportunities').select(DEAL_COLS).eq('id', input.opportunityId).maybeSingle()
  if (dealError) throw new Error(`deal: ${dealError.message}`)
  if (!dealRow) return { ok: false, status: 404, error: 'Opportunity not found' }
  const deal = dealRow as unknown as Deal

  const existing = await dealSaleContracts(admin, orgId, deal.id)
  const unfinished = existing.find(isUnfinishedUpload)
  if (unfinished) {
    const done = await finish(admin, orgId, deal, unfinished)
    if (done.ok && done.projectId) await tieFilesToSale(admin, orgId, deal.id, done.projectId)
    return done
  }

  // The pipeline's own project match: this deal's, else its lead's not yet tied to a deal.
  const { data: own, error: ownError } = await db.from('projects').select('id, opportunity_id').eq('opportunity_id', deal.id).limit(1)
  const { data: byLead, error: leadError } = deal.lead_id && !own?.length ? await db.from('projects').select('id, opportunity_id').eq('lead_id', deal.lead_id).limit(1) : { data: [], error: null }
  if (ownError || leadError) throw new Error('deal project could not be read')
  const project = ((own?.[0] ?? byLead?.[0]) as { id: string; opportunity_id: string | null } | undefined) ?? null
  const { data: jobRows, error: jobError } = project ? await db.from('production_jobs').select('id, job_number, status').eq('project_id', project.id) : { data: [], error: null }
  if (jobError) throw new Error(`deal job: ${jobError.message}`)
  const jobs = (jobRows ?? []) as Array<{ id: string; job_number: string | null; status: string | null }>
  const live = project && (!project.opportunity_id || project.opportunity_id === deal.id) ? jobs.find((j) => j.status !== CANCELLED_JOB_STATUS) : undefined
  const signed = existing.find((c) => c.status === 'completed')

  const onlyFile = async (): Promise<UploadedContractResult> => {
    if (!input.file) return { ok: false, status: 400, error: 'Choose the file first.' }
    if (await listContractFile(admin, orgId, deal.id, actor.id, input.file)) await note(admin, orgId, deal.id, actor.id, `Contract file added: ${input.file.name}`)
    if (project && live) await tieFilesToSale(admin, orgId, deal.id, project.id)
    return { ok: true, projectId: live ? project!.id : null, jobId: live?.id ?? null, jobNumber: live?.job_number ?? null, filed: true }
  }
  if (signed) {
    if (input.fileOnly) return onlyFile()
    // The same upload sent again (the answer never reached the phone): open its job, change nothing.
    const again = cleanContractPrice(input.price)
    if (isUploadedContract(signed) && live && (again === null || same(again, signed.project_cost))) return { ok: true, projectId: project!.id, jobId: live.id, jobNumber: live.job_number, already: true }
    return ALREADY_SIGNED
  }
  if (project?.opportunity_id && project.opportunity_id !== deal.id) {
    return { ok: false, status: 409, code: 'other_deal', error: 'This lead already has a project from another deal. Upload the contract on that deal, or add a new deal from the customer file.' }
  }
  if (live) return onlyFile()
  if (jobs.length) {
    return { ok: false, status: 409, code: 'job_cancelled', error: 'The job on this deal was cancelled. An admin or owner must undo the cancel on the job first, then add the contract.' }
  }
  if (input.fileOnly) return { ok: false, status: 409, code: 'no_job', error: 'This deal has no signed sale yet. Add the contract as the sale first.' }

  const waiting = input.file ? null : await newestContractFile(admin, orgId, deal.id)
  const path = input.file?.path ?? waiting?.path
  if (!path) return { ok: false, status: 400, error: 'Choose the signed contract first.' }
  const fresh = input.file ? await listContractFile(admin, orgId, deal.id, actor.id, input.file) : false
  const hold = async (why: { status: number; error: string; code?: string; suggestedTax?: number }, forOffice = false): Promise<UploadedContractResult> => {
    if (forOffice && fresh) await note(admin, orgId, deal.id, actor.id, 'Signed contract uploaded. Waiting for the office to finish the sale.')
    return { ok: false, ...why, kept: true }
  }

  const { accepted, all: quotes } = await dealQuotes(admin, orgId, deal.id)
  const latest = accepted[0] ?? quotes[0] ?? null
  const blank = input.price === undefined || input.price === null || String(input.price).trim() === ''
  const typed = blank ? null : cleanContractPrice(input.price)
  if (!blank && typed === null) return hold(PRICE_NEEDED)
  const price = typed ?? (accepted[0] ? quotePrice(accepted[0]) || null : null)
  // Any price but the total of a quote the customer was given is the office's to enter: a wrong one becomes a sale and commission.
  const office = await canRecordMoney(admin, actor)
  if (!office && !(price && latest && !isDraft(latest) && isQuotePrice(latest, price))) return hold(OFFICE_PRICE, true)
  if (!price) return hold(PRICE_NEEDED)

  const priced = await quoteAndTax(admin, orgId, deal.customer_id, quotes, accepted[0] ?? null, price, input.salesTax)
  // Who is paid on the sale does not decide how much of it is tax.
  if (!office && (!priced.ok || priced.asked)) return hold(OFFICE_TAX, true)
  if (!priced.ok) return hold(priced)
  const { quote, tax } = priced
  if (quote) {
    const refusal = await quotePriceRefusal(admin, orgId, quote.id)
    if (refusal) return hold(refusal)
  }
  const mismatch = await agreementAmountRefusal(admin, orgId, actor, { proposalId: quote?.id ?? null, projectCost: price })
  if (mismatch) return hold(mismatch)
  const when = await saleDayFor(admin, orgId, input.signedOn)
  if (!when.ok) return hold(when)

  const [{ data: customerRow }, { data: leadRow }] = await Promise.all([
    deal.customer_id ? db.from('customers').select('name, phone, email, address_text').eq('id', deal.customer_id).maybeSingle() : { data: null },
    deal.lead_id ? db.from('leads').select('homeowner_name, phone, email, address_text').eq('id', deal.lead_id).maybeSingle() : { data: null },
  ])
  const customer = customerRow as Person | null
  const lead = leadRow as Person | null

  // Last answer, first write: who closed and set it is confirmed through the one writer, before the signed contract locks it.
  const credit = await confirmSaleCredit(admin, { orgId, opportunityId: deal.id, actor, input: input.saleCredit })
  if (!credit.ok) return credit.code === 'credit_not_yours' ? hold(OFFICE_CREDIT, true) : hold(credit)

  const at = new Date().toISOString()
  const { columns: tokenColumns } = newSigningTokenColumns('contract')
  const { data: made, error: insertError } = await db
    .from('order_form_contracts')
    .insert({
      ...tokenColumns,
      token_expires_at: new Date(Date.now() + TOKEN_DAYS * 86_400_000).toISOString(),
      id: contractIdFor(deal.id, new Set(existing.map((c) => c.id))),
      agreement_type: 'installation',
      status: 'draft', // not a sale and not signable until it wins, below
      opportunity_id: deal.id,
      proposal_id: quote?.id ?? null,
      customer_name: customer?.name?.trim() || lead?.homeowner_name?.trim() || 'Customer',
      customer_email: customer?.email ?? lead?.email ?? null,
      customer_phone: customer?.phone ?? lead?.phone ?? null,
      project_address: deal.address_text?.trim() || lead?.address_text?.trim() || customer?.address_text?.trim() || '',
      project_cost: price,
      total_squares: deal.roof_squares ?? null,
      scope_roof_replacement: deal.project_type === 'roofing',
      scope_siding: deal.project_type === 'siding',
      scope_other: deal.project_type === 'windows' ? 'Windows' : null,
      ...financingOf(quote, price, deal.job_source),
      deposit_amount: 0,
      pdf_url: path,
      pdf_storage_path: path,
      created_by: actor.id,
      signing_steps: {
        uploaded: at, engine: at, signed_note: at, customer_email: at,
        uploaded_signed_on: when.signedOn, uploaded_sale_day: when.day,
        ...(tax === null ? {} : { uploaded_tax: tax.toFixed(2) }),
      },
    })
    .select(CONTRACT_COLS)
    .single()
  if (insertError?.code === '23505') return { ok: false, status: 409, code: 'already_saving', error: 'This contract is already being saved. Refresh the page in a moment.' }
  if (insertError || !made) {
    console.error('[uploaded-contract] not recorded', deal.id, insertError?.message)
    return { ok: false, status: 500, error: 'The contract could not be saved. Please try again.', kept: true }
  }
  // One winner between this file and a customer signing online, decided by the database row by row. First every agreement still waiting
  // for a signature is closed: the signing route saves a signature only over `pending_customer`, so each is either closed here or already
  // signed, and then the look below sees it. Last, this one counts only if it is still untouched: a signature voids it first.
  const draft = made as unknown as ContractRow
  const lose = async () => {
    await db.from('order_form_contracts').update({ status: 'voided' }).eq('id', draft.id).eq('status', 'draft')
    return ALREADY_SIGNED
  }
  const { error: closeError } = await db.from('order_form_contracts').update({ status: 'voided' }).eq('opportunity_id', deal.id).in('agreement_type', [...SALE_AGREEMENT_TYPES]).neq('id', draft.id).in('status', ['draft', 'pending_customer'])
  if (closeError) throw new Error(`waiting agreements: ${closeError.message}`)
  if ((await dealSaleContracts(admin, orgId, deal.id)).some((c) => c.status === 'completed')) return lose()
  const { data: won, error: winError } = await db.from('order_form_contracts').update({ status: 'completed', customer_signed_at: when.at.toISOString() }).eq('id', draft.id).eq('status', 'draft').select(CONTRACT_COLS)
  if (winError) throw new Error(`uploaded contract: ${winError.message}`)
  const contract = (won as unknown as ContractRow[])[0]
  if (!contract) return ALREADY_SIGNED
  const done = await finish(admin, orgId, deal, contract)
  if (done.ok && done.projectId) await tieFilesToSale(admin, orgId, deal.id, done.projectId)
  if (done.ok || done.code === 'not_finished') await note(admin, orgId, deal.id, actor.id, `Signed contract uploaded (signed ${when.signedOn}).${done.ok ? ' Job created.' : ' The job was not created yet.'}`)
  return done.ok && when.day !== when.signedOn ? { ...done, countsFrom: when.day } : done
}

/** Why this job's price can no longer be corrected here (null = it still can). An unreadable answer throws: never "nothing moved". */
async function moneyMoved(admin: SupabaseClient, orgId: string, jobId: string): Promise<string | null> {
  const db = orgDb(admin, orgId)
  const some = async (table: string, narrow: (q: any) => any = (q) => q) => {
    const { data, error } = await narrow(db.from(table).select('job_id').eq('job_id', jobId)).limit(1)
    if (error) throw new Error(`${table}: ${error.message}`)
    return (data ?? []).length > 0
  }
  const { data: job, error } = await db.from('production_jobs').select('status, payroll_sent_at, payroll_settled_externally_at').eq('id', jobId).maybeSingle()
  if (error || !job) throw new Error('job could not be read')
  const j = job as { status: string | null; payroll_sent_at: string | null; payroll_settled_externally_at: string | null }
  if (j.status === CANCELLED_JOB_STATUS) return 'This job was cancelled. Undo the cancel first.'
  // org-scope-ok: jobId is this company's job (read just above); older payments carry no org_id
  const { data: paid, error: paidError } = await admin.from('job_payments').select('job_id').eq('job_id', jobId).limit(1)
  if (paidError) throw new Error(`job_payments: ${paidError.message}`)
  if (paid?.length) return 'A payment is already recorded on this job, so its price is fixed. Use a change order.'
  if (await some('job_invoices', (q) => q.not('status', 'in', '(draft,void)'))) return 'An invoice was already sent for this job, so its price is fixed. Void the invoice first, or use a change order.'
  if (await some('job_change_orders', (q) => q.eq('status', 'completed'))) return 'A change order is already signed on this job, so its price is fixed. Use another change order.'
  if (j.payroll_sent_at || j.payroll_settled_externally_at || (await some('payroll_payout_lines')) || (await some('payroll_job_snapshots')) || (await some('job_payroll_state', (q) => q.or('locked_at.not.is.null,paid_at.not.is.null')))) {
    return 'Commission on this job already went to payroll, so its price is fixed. Use a change order.'
  }
  return null
}

/**
 * Put right a wrong price or file on an uploaded contract (the route lets only admins and owners in). The old file stays on the deal; the
 * price goes through the same pipeline and money writer as the first time; the change is on the job's history before anything moves.
 */
export async function correctUploadedContract(
  admin: SupabaseClient,
  orgId: string,
  actor: Actor,
  input: { opportunityId: string; file: ContractFile | null; price?: unknown; salesTax?: unknown; reason?: unknown }
): Promise<UploadedContractResult> {
  const db = orgDb(admin, orgId)
  const { data: dealRow, error: dealError } = await db.from('opportunities').select(DEAL_COLS).eq('id', input.opportunityId).maybeSingle()
  if (dealError) throw new Error(`deal: ${dealError.message}`)
  if (!dealRow) return { ok: false, status: 404, error: 'Opportunity not found' }
  const deal = dealRow as unknown as Deal
  const contract = (await dealSaleContracts(admin, orgId, deal.id)).find((c) => c.status === 'completed' && isUploadedContract(c))
  if (!contract) return { ok: false, status: 409, code: 'no_upload', error: 'This deal has no uploaded contract to correct.' }
  if (isUnfinishedUpload(contract)) return { ...NOT_FINISHED, error: 'Finish creating the job first, then correct the contract.' }
  const { data: project } = await db.from('projects').select('id').eq('opportunity_id', deal.id).limit(1).maybeSingle()
  const projectId = (project as { id: string } | null)?.id
  const { data: jobRow } = projectId ? await db.from('production_jobs').select('id, job_number').eq('project_id', projectId).limit(1).maybeSingle() : { data: null }
  const job = jobRow as { id: string; job_number: string | null } | null
  if (!projectId || !job) return NOT_FINISHED

  const was = amount(contract.project_cost)
  const typed = input.price === undefined || input.price === null || String(input.price).trim() === '' ? was : cleanContractPrice(input.price)
  if (typed === null) return { ok: false, ...PRICE_NEEDED }
  const steps = { ...(contract.signing_steps ?? {}) }
  const patch: Record<string, unknown> = {}
  const changes: Parameters<typeof recordJobChanges>[5] = []
  if (typed !== was || (input.salesTax !== undefined && input.salesTax !== null && String(input.salesTax).trim() !== '')) {
    const { accepted, all } = await dealQuotes(admin, orgId, deal.id)
    const priced = await quoteAndTax(admin, orgId, deal.customer_id, all, accepted[0] ?? null, typed, input.salesTax)
    if (!priced.ok) return priced
    if (typed !== was || priced.tax !== uploadedContractTax(contract)) {
      const fixed = await moneyMoved(admin, orgId, job.id)
      if (fixed) return { ok: false, status: 409, code: 'price_fixed', error: fixed }
      const refusal = (priced.quote && (await quotePriceRefusal(admin, orgId, priced.quote.id))) || (await agreementAmountRefusal(admin, orgId, actor, { proposalId: priced.quote?.id ?? null, projectCost: typed }))
      if (refusal) return { ok: false, ...refusal }
      const taxWas = uploadedContractTax(contract)
      delete steps.uploaded_tax
      if (priced.tax !== null) steps.uploaded_tax = priced.tax.toFixed(2)
      Object.assign(patch, { project_cost: typed, proposal_id: priced.quote?.id ?? null, ...financingOf(priced.quote, typed, deal.job_source), signing_steps: steps, signing_finalized_at: null, signing_finalize_lease_at: new Date().toISOString() }) // leased: nobody else finishes it before the money is checked again
      changes.push({ field: 'sale_amount', label: 'Contract price', old: was, new: typed })
      if (taxWas !== priced.tax) changes.push({ field: 'sale_amount', label: 'Sales tax in the contract price', old: taxWas ?? 'from the quote', new: priced.tax ?? 'from the quote' })
    }
  }
  if (input.file) {
    const before = (await db.from('files').select('file_name').eq('storage_path', contract.pdf_storage_path ?? '').limit(1).maybeSingle()).data as { file_name?: string | null } | null
    Object.assign(patch, { pdf_url: input.file.path, pdf_storage_path: input.file.path })
    changes.push({ field: 'contract_file', label: 'Contract file', old: before?.file_name ?? 'the first file', new: input.file.name })
  }
  if (!changes.length) return { ok: false, status: 400, code: 'nothing_changed', error: 'Nothing to change: type a different price or choose another file.' }

  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 400) : ''
  if (!reason) return { ok: false, status: 400, code: 'reason_needed', error: 'Say why this is being corrected.' }
  if (!(await recordJobChanges(admin, orgId, job.id, actor.id, 'billing', changes, `Uploaded contract corrected: ${reason}`))) {
    return { ok: false, status: 503, code: 'not_recorded', error: 'The change could not be recorded, so nothing was changed. Please try again.' }
  }
  if (input.file) await listContractFile(admin, orgId, deal.id, actor.id, input.file)
  // Only over the row just read: two people correcting at once, or a cancel in between, never mix.
  const { data: saved, error: saveError } = await db.from('order_form_contracts').update(patch).eq('id', contract.id).eq('status', 'completed').eq('project_cost', was).not('signing_finalized_at', 'is', null).select(CONTRACT_COLS)
  const row = (saved as unknown as ContractRow[] | null)?.[0]
  // Looked at again now that the new price is on the contract and before it reaches the job: money recorded before that write is seen
  // here and the old price goes back; money recorded after it was recorded on the corrected price.
  if (row && 'project_cost' in patch) {
    const moved = await moneyMoved(admin, orgId, job.id).catch(() => 'The payments on this job could not be checked, so nothing was changed. Please try again.')
    if (moved) {
      const old = Object.fromEntries(Object.keys(patch).map((k) => [k, (contract as unknown as Record<string, unknown>)[k] ?? null]))
      const { data: back, error: backError } = await db.from('order_form_contracts').update(old).eq('id', contract.id).eq('status', 'completed').eq('project_cost', typed).select('id')
      if (backError || !back?.length) console.error('[uploaded-contract] price correction not put back', contract.id, backError?.message)
      await recordJobChanges(admin, orgId, job.id, actor.id, 'billing', [], 'The contract correction just above did not go through; nothing was changed.')
      return { ok: false, status: 409, code: 'price_fixed', error: moved }
    }
  }
  if (saveError || !row) {
    await recordJobChanges(admin, orgId, job.id, actor.id, 'billing', [], 'The contract correction just above did not go through; nothing was changed.')
    return { ok: false, status: 409, code: 'changed', error: 'This contract changed while you were correcting it. Refresh the page and try again.' }
  }
  if (input.file) {
    await db.from('projects').update({ contract_pdf_path: input.file.path }).eq('id', projectId)
    await tieFilesToSale(admin, orgId, deal.id, projectId)
  }
  if (!('project_cost' in patch)) return { ok: true, projectId, jobId: job.id, jobNumber: job.job_number }
  // No longer financed: the lender fee the pipeline had added as a cost goes with it.
  if (contract.payment_method === 'finance' && patch.payment_method !== 'finance') {
    await db.from('job_cost_lines').update({ deleted_at: new Date().toISOString() }).eq('job_id', job.id).eq('description', DEALER_FEE_COST_LINE_DESCRIPTION).is('deleted_at', null)
  }
  await db.from('order_form_contracts').update({ signing_finalize_lease_at: null }).eq('id', row.id)
  return finish(admin, orgId, deal, row)
}
