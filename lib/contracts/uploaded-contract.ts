/**
 * A contract signed outside the CRM and uploaded on the deal counts exactly like one signed here (server only).
 *
 * It becomes an ordinary completed `order_form_contracts` row whose document is the uploaded file, then goes through the ONE
 * signing pipeline (app/api/contracts/sign `finishSignedContract`, the same call a quote approval makes): project, job, sale date,
 * commission base, owner notice. No second "won" or job writer. `signing_steps.uploaded` marks it; the steps that only make sense
 * for an e-signature (certificate, "signed from IP" note, customer email) are recorded as done, so nothing goes to the customer.
 *
 * A deal that already has a live job only gets the file: an upload never re-prices a job (or its paid commission).
 *
 * Callers: the deal's "Signed Contract" upload, and "Send to operations" for a file uploaded before this existed.
 */
import { createHash } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'

import { POST as signContract } from '@/app/api/contracts/sign/route'
import { isUnfinishedUpload } from '@/lib/contracts/terms'
import { soldDealPin, type PinnedPlace } from '@/lib/deal-own-pin'
import { roundMoney } from '@/lib/money'
import { agreementAmountRefusal, quotePriceRefusal } from '@/lib/quotes/agreement-price'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { newSigningTokenColumns, signingTokenOf } from '@/lib/signing-tokens'
import { orgDb } from '@/lib/supabase/org-db'

/** The signing token is never sent to anyone; far out so a late retry still finishes. */
const TOKEN_DAYS = 3650
const DEAL_COLS =
  'id, customer_id, lead_id, owner_user_id, address_text, project_type, roof_squares, siding_squares, vents_count, layers, total_windows, windows_by_type, lat, lng, job_source, insurance_stage'
const CONTRACT_COLS = 'id, status, signing_steps, signing_finalized_at, signing_token, signing_token_enc'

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
}
type Quote = {
  id: string
  status: string | null
  accepted_at: string | null
  total: number | string | null
  financed_contract_total: number | string | null
  financing_program_id: string | null
  financing_lender_name: string | null
}
type Actor = Parameters<typeof agreementAmountRefusal>[2]

export type UploadedContractResult =
  /** `filed` = the deal already had a live job: only the document was stored, no sale or money changed. */
  | { ok: true; projectId: string; jobId: string; jobNumber: string | null; filed?: true }
  | { ok: false; status: number; error: string; code?: string }

export const PRICE_NEEDED = { status: 400, code: 'price_needed', error: 'Type the contract price from the signed contract.' } as const
const NOT_FINISHED = {
  ok: false,
  status: 503,
  code: 'not_finished',
  error: 'The contract is saved, but the job is not ready yet. Wait two minutes and try again.',
} as const

const isAccepted = (q: Quote) => q.status === 'accepted' || !!q.accepted_at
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
    const h = createHash('sha256').update(`uploaded-contract:${opportunityId}:${n}`).digest('hex')
    const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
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

/** The file uploaded on a deal as its signed contract, newest first (none = null). */
export async function findUploadedContractFile(admin: SupabaseClient, orgId: string, opportunityId: string): Promise<string | null> {
  const { data, error } = await orgDb(admin, orgId)
    .from('files')
    .select('storage_path')
    .eq('opportunity_id', opportunityId)
    .eq('tag', 'contract')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw new Error(`uploaded contract: ${error.message}`)
  return (data?.[0] as { storage_path?: string | null } | undefined)?.storage_path ?? null
}

/** Runs what the signing pipeline has left to do for this contract, then what the upload adds. Safe to repeat: no second job. */
async function finish(admin: SupabaseClient, orgId: string, deal: Deal, contract: ContractRow): Promise<UploadedContractResult> {
  const db = orgDb(admin, orgId)
  const token = signingTokenOf(contract)
  if (!token) return NOT_FINISHED
  const projectOf = async () =>
    (await db.from('projects').select('id, contract_pdf_path, lat, lng').eq('opportunity_id', deal.id).limit(1)).data?.[0] as { id: string; contract_pdf_path: string | null } | undefined
  const before = await projectOf()

  // Already completed, so the route takes its recovery path: it never touches the status or the signed fields.
  const res = await signContract(
    new NextRequest('http://internal.invalid/api/contracts/sign', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, printName: 'Uploaded contract', signature: 'typed:uploaded' }),
    })
  )
  if (!res.ok) return NOT_FINISHED

  const project = await projectOf()
  if (!project) return NOT_FINISHED
  const { data: jobs } = await db.from('production_jobs').select('id, job_number').eq('project_id', project.id).limit(1)
  const job = (jobs as Array<{ id: string; job_number: string | null }> | null)?.[0]
  if (!job) return NOT_FINISHED

  // What the deal knows and the agreement does not: its pin and measurements (new project only), the insurance stage (the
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

/**
 * Record a deal's uploaded signed contract and make its job. `storeFile` runs only after every check passed, so a refused upload
 * leaves nothing behind. With no price typed and none known from an accepted quote it asks for one (`price_needed`).
 */
export async function recordUploadedContract(
  admin: SupabaseClient,
  orgId: string,
  actor: Actor,
  input: { opportunityId: string; price: unknown; storeFile: (() => Promise<string | null>) | null }
): Promise<UploadedContractResult> {
  const db = orgDb(admin, orgId)
  const { data: dealRow, error: dealError } = await db.from('opportunities').select(DEAL_COLS).eq('id', input.opportunityId).maybeSingle()
  if (dealError) throw new Error(`deal: ${dealError.message}`)
  if (!dealRow) return { ok: false, status: 404, error: 'Opportunity not found' }
  const deal = dealRow as unknown as Deal

  const existing = await dealSaleContracts(admin, orgId, deal.id)
  const unfinished = existing.find(isUnfinishedUpload)
  if (unfinished) return finish(admin, orgId, deal, unfinished)
  if (existing.some((c) => c.status === 'completed')) return { ok: false, status: 409, code: 'already_signed', error: 'This deal already has a signed contract.' }
  if (!input.storeFile) return { ok: false, status: 400, error: 'No file provided' }

  // The pipeline's own project match: this deal's, else its lead's not yet tied to a deal.
  const { data: own, error: ownError } = await db.from('projects').select('id, opportunity_id').eq('opportunity_id', deal.id).limit(1)
  const { data: byLead, error: leadError } = deal.lead_id && !own?.length ? await db.from('projects').select('id, opportunity_id').eq('lead_id', deal.lead_id).limit(1) : { data: [], error: null }
  if (ownError || leadError) throw new Error('deal project could not be read')
  const project = ((own?.[0] ?? byLead?.[0]) as { id: string; opportunity_id: string | null } | undefined) ?? null
  if (project?.opportunity_id && project.opportunity_id !== deal.id) {
    return { ok: false, status: 409, code: 'other_deal', error: 'This lead already has a project from another deal. Upload the contract on that deal, or add a new deal from the customer file.' }
  }
  if (project) {
    const { data: jobs, error: jobError } = await db.from('production_jobs').select('id, job_number').eq('project_id', project.id).neq('status', 'cancelled').limit(1)
    if (jobError) throw new Error(`deal job: ${jobError.message}`)
    const job = (jobs as Array<{ id: string; job_number: string | null }>)[0]
    if (job) return (await input.storeFile()) ? { ok: true, projectId: project.id, jobId: job.id, jobNumber: job.job_number, filed: true } : { ok: false, status: 500, error: 'Failed to upload file' }
  }

  // Sale credit follows the deal's closer; never let it fall to whoever uploaded the file.
  if (!deal.owner_user_id) return { ok: false, status: 409, code: 'closer_needed', error: 'Choose who closed this deal first, then add the contract.' }

  const { data: quoteRows, error: quoteError } = await db
    .from('proposals')
    .select('id, status, accepted_at, total, financed_contract_total, financing_program_id, financing_lender_name, created_at')
    .eq('opportunity_id', deal.id)
    .order('created_at', { ascending: false })
  if (quoteError) throw new Error(`deal quotes: ${quoteError.message}`)
  const quotes = ((quoteRows ?? []) as unknown as Quote[]).filter((q) => q.status !== 'declined')
  const accepted = quotes.filter(isAccepted).sort((a, b) => String(b.accepted_at ?? '').localeCompare(String(a.accepted_at ?? '')))
  const typed = input.price === undefined || input.price === null || String(input.price).trim() === '' ? null : cleanContractPrice(input.price)
  if (typed === null && input.price != null && String(input.price).trim() !== '') return { ok: false, ...PRICE_NEEDED }
  const price = typed ?? (accepted[0] ? quotePrice(accepted[0]) || null : null)
  if (!price) return { ok: false, ...PRICE_NEEDED }
  // The quote this contract came from (its sales tax comes off the commission base): the one with this very price, else the accepted one.
  const quote = [...accepted, ...quotes].find((q) => same(price, q.total) || same(price, q.financed_contract_total)) ?? accepted[0] ?? null

  if (quote) {
    const hold = await quotePriceRefusal(admin, orgId, quote.id)
    if (hold) return { ok: false, ...hold }
  }
  const mismatch = await agreementAmountRefusal(admin, orgId, actor, { proposalId: quote?.id ?? null, projectCost: price })
  if (mismatch) return { ok: false, ...mismatch }

  const [{ data: customerRow }, { data: leadRow }] = await Promise.all([
    deal.customer_id ? db.from('customers').select('name, phone, email, address_text').eq('id', deal.customer_id).maybeSingle() : { data: null },
    deal.lead_id ? db.from('leads').select('homeowner_name, phone, email, address_text').eq('id', deal.lead_id).maybeSingle() : { data: null },
  ])
  const customer = customerRow as Person | null
  const lead = leadRow as Person | null
  const financed = !!quote?.financing_program_id && (same(price, quote.financed_contract_total) || !same(price, quote.total))

  const path = await input.storeFile()
  if (!path) return { ok: false, status: 500, error: 'Failed to upload file' }

  const now = new Date()
  const at = now.toISOString()
  const { columns: tokenColumns } = newSigningTokenColumns('contract')
  const { data: made, error: insertError } = await db
    .from('order_form_contracts')
    .insert({
      ...tokenColumns,
      token_expires_at: new Date(now.getTime() + TOKEN_DAYS * 86_400_000).toISOString(),
      id: contractIdFor(deal.id, new Set(existing.map((c) => c.id))),
      agreement_type: 'installation',
      status: 'completed',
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
      payment_method: financed ? 'finance' : deal.job_source === 'insurance' ? 'insurance' : 'other',
      finance_company: financed ? quote?.financing_lender_name ?? null : null,
      deposit_amount: 0,
      customer_signed_at: at,
      pdf_url: path,
      pdf_storage_path: path,
      created_by: actor.id,
      signing_steps: { uploaded: at, engine: at, signed_note: at, customer_email: at },
    })
    .select(CONTRACT_COLS)
    .single()
  if (insertError?.code === '23505') return { ok: false, status: 409, code: 'already_saving', error: 'This contract is already being saved. Refresh the page in a moment.' }
  if (insertError || !made) {
    console.error('[uploaded-contract] not recorded', deal.id, insertError?.message)
    return { ok: false, status: 500, error: 'The contract could not be saved. Please try again.' }
  }
  const contract = made as unknown as ContractRow

  // The customer signed the copy we sent while this one was being saved: theirs stands (the pipeline would void it).
  if ((await dealSaleContracts(admin, orgId, deal.id)).some((c) => c.id !== contract.id && c.status === 'completed')) {
    await db.from('order_form_contracts').update({ status: 'voided' }).eq('id', contract.id)
    return { ok: false, status: 409, code: 'already_signed', error: 'This deal already has a signed contract.' }
  }
  return finish(admin, orgId, deal, contract)
}
