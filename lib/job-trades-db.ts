/**
 * Database side of job trades — see `lib/job-trades.ts` for the model.
 * Server only.
 */

import { chunks } from '@/lib/id-chunks'
import type { SupabaseClient } from '@supabase/supabase-js'

import { jobStatusWord, recordJobChanges } from '@/lib/job-changes'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { orgDb } from '@/lib/supabase/org-db'
import { IN_CHUNK, selectIn } from '@/lib/supabase-fetch-all-pages'
import {
  JOB_TRADE_COLUMNS,
  deriveJobSchedule,
  newCrewLinkToken,
  tradesOnJob,
  type DerivedJobSchedule,
  type JobTradeCrew,
  type JobTradeFacts,
  type JobTradeRow,
} from '@/lib/job-trades'
import {
  detectTradesFromLineItems,
  loadOrgTrades,
  primaryTradeForJobType,
  tradesComeFromQuote,
  tradeLabel,
  activeTrades,
  sortTradeSlugs,
  type OrgTrade,
  type Trade,
} from '@/lib/org-trades'

/** Each job's crew rows (trade, status, day and crew). */
async function loadCrewTradesByJob(
  admin: SupabaseClient,
  orgId: string,
  jobIds: string[]
): Promise<Map<string, JobTradeCrew[]>> {
  const ids = Array.from(new Set(jobIds.filter(Boolean)))
  const byJob = new Map<string, JobTradeCrew[]>()
  type Sub = { company_name: string | null }
  type CrewRow = { job_id: string; trade: Trade; status: string; scheduled_date?: string | null; install_days?: number | string | null; assigned_sub?: Sub | Sub[] | null }
  const rows = await selectIn<CrewRow>(ids, (chunk, from, to) =>
    admin
      .from('work_orders')
      .select('job_id, trade, status, scheduled_date, install_days, assigned_sub:sub_contractors!work_orders_assigned_sub_id_fkey(company_name)')
      .eq('org_id', orgId)
      .eq('work_order_type', 'install')
      .in('job_id', chunk)
      .not('trade', 'is', null)
      .order('created_at')
      .order('id')
      .range(from, to)
  )
  for (const row of rows) {
    const list = byJob.get(row.job_id) ?? []
    const sub = Array.isArray(row.assigned_sub) ? row.assigned_sub[0] : row.assigned_sub
    list.push({ trade: row.trade, status: row.status, date: row.scheduled_date ?? null, days: row.install_days ?? null, crew: sub?.company_name ?? null })
    byJob.set(row.job_id, list)
  }
  return byJob
}

type SignedScopeRow = {
  proposal_id: string | null
  opportunity_id: string | null
  scope_gutters: boolean | null
  scope_siding: boolean | null
  scope_other: string | null
  scope_of_work: string | null
  additional_products: string | null
}

const SIGNED_SCOPE_COLUMNS = 'proposal_id, opportunity_id, scope_gutters, scope_siding, scope_other, scope_of_work, additional_products'

/**
 * Trades named by each FINISHED job's signed sale agreement: its ticked boxes, its typed scope and the lines of the quote it
 * signed, through the same detector as the crew rows ({@link detectTradesFromLineItems}). Agreements match as on the job page:
 * the job's proposal first, else its project's opportunity; never by address.
 */
async function loadSignedTradesByJob(
  admin: SupabaseClient,
  orgId: string,
  jobIds: string[],
  orgTrades: readonly OrgTrade[]
): Promise<Map<string, Trade[]>> {
  type Job = { id: string; linked_proposal_id: string | null; accepted_proposal_id: string | null; project: { opportunity_id: string | null } | { opportunity_id: string | null }[] | null }
  const db = orgDb(admin, orgId)
  const out = new Map<string, Trade[]>()
  const jobs = (await selectIn<Job>(jobIds, (chunk) =>
    db.from('production_jobs').select('id, linked_proposal_id, accepted_proposal_id, project:projects(opportunity_id)').in('id', chunk).in('status', ['complete', 'collected'])
  )).map((j) => ({
    id: j.id,
    proposalId: j.linked_proposal_id || j.accepted_proposal_id,
    opportunityId: (Array.isArray(j.project) ? j.project[0] : j.project)?.opportunity_id ?? null,
  }))
  const contractsBy = async (column: 'proposal_id' | 'opportunity_id', values: Array<string | null>) => {
    const by = new Map<string, SignedScopeRow[]>()
    const rows = await selectIn<SignedScopeRow>(Array.from(new Set(values.filter((v): v is string => !!v))), (chunk, from, to) =>
      db.from('order_form_contracts').select(SIGNED_SCOPE_COLUMNS).in(column, chunk).eq('status', 'completed').in('agreement_type', [...SALE_AGREEMENT_TYPES]).order('id').range(from, to)
    )
    for (const r of rows) by.set(r[column] as string, [...(by.get(r[column] as string) ?? []), r])
    return by
  }
  const [byProposal, byOpportunity] = await Promise.all([contractsBy('proposal_id', jobs.map((j) => j.proposalId)), contractsBy('opportunity_id', jobs.map((j) => j.opportunityId))])
  const signed = jobs.map((job) => {
    const mine = job.proposalId ? byProposal.get(job.proposalId) ?? [] : []
    return { id: job.id, contracts: mine.length > 0 ? mine : job.opportunityId ? byOpportunity.get(job.opportunityId) ?? [] : [] }
  })

  type Line = { proposal_id: string; name: string | null; category: string | null }
  const linesByProposal = new Map<string, Line[]>()
  const lines = await selectIn<Line>(Array.from(new Set(signed.flatMap((j) => j.contracts.map((c) => c.proposal_id)).filter((v): v is string => !!v))), (chunk, from, to) =>
    // org-scope-ok: the quote ids come from agreements read company-scoped just above
    admin.from('proposal_line_items').select('proposal_id, name, category').in('proposal_id', chunk).order('id').range(from, to)
  )
  for (const line of lines) {
    const list = linesByProposal.get(line.proposal_id)
    if (list) list.push(line)
    else linesByProposal.set(line.proposal_id, [line])
  }

  for (const job of signed) {
    const items = job.contracts.flatMap((c) => [
      { name: c.scope_gutters ? 'Gutters' : null }, // roofing-ok: the signed form's ticked box, fed to the trade detector, never shown
      { name: c.scope_siding ? 'Siding' : null }, // roofing-ok: same, never shown
      { name: c.scope_other },
      { name: c.scope_of_work },
      { name: c.additional_products },
      ...(c.proposal_id ? linesByProposal.get(c.proposal_id) ?? [] : []),
    ])
    const found = detectTradesFromLineItems(items, orgTrades)
    if (found.length > 0) out.set(job.id, found)
  }
  return out
}

/** THE read behind every trade chip, tag and filter ({@link tradesOnJob}). Read-only; throws on a failed read. */
export async function loadJobTradeFacts(
  admin: SupabaseClient,
  orgId: string,
  jobIds: string[],
  orgTrades: readonly OrgTrade[]
): Promise<Map<string, JobTradeFacts>> {
  const ids = Array.from(new Set(jobIds.filter(Boolean)))
  const [crews, signed] = await Promise.all([loadCrewTradesByJob(admin, orgId, ids), loadSignedTradesByJob(admin, orgId, ids, orgTrades)])
  return new Map(ids.map((id) => [id, { crews: crews.get(id) ?? [], signed: signed.get(id) ?? [] }]))
}

/**
 * Sets `trades` (company labels) on each board job, for the trade filter and dots. Returns the company's trade list in the order the
 * color coding counts (the same list /projects and the job page pass to TradeChip). A failed read logs and leaves the jobs as they were.
 */
export async function enrichJobsWithTrades(admin: SupabaseClient, orgId: string, jobs: unknown[]): Promise<Array<{ slug: string; label: string }>> {
  const list = jobs as Array<{ id: string; job_type?: string | null; trades?: { slug: string; label: string }[]; project?: { scope_of_work?: string | null } | { scope_of_work?: string | null }[] | null }>
  if (list.length === 0) return []
  try {
    const orgTrades = await loadOrgTrades(admin, orgId)
    const facts = await loadJobTradeFacts(admin, orgId, list.map((j) => j.id), orgTrades)
    for (const job of list) {
      const project = Array.isArray(job.project) ? job.project[0] : job.project
      job.trades = tradesOnJob({ ...facts.get(job.id), jobType: job.job_type, scopeText: project?.scope_of_work }, orgTrades)
        .map((slug) => ({ slug, label: tradeLabel(slug, orgTrades) }))
    }
    const slugs = [...activeTrades(orgTrades).map((t) => t.slug), ...list.flatMap((j) => (j.trades ?? []).map((t) => t.slug))]
    return sortTradeSlugs(slugs, orgTrades).map((slug) => ({ slug, label: tradeLabel(slug, orgTrades) }))
  } catch (e) {
    console.error('[job-trades] board trades failed', e)
    return []
  }
}

/* ------------------------------------------------------------------------ *
 * ensureJobTrades
 * ------------------------------------------------------------------------ */

type EnsureJobRow = {
  id: string
  org_id: string
  project_id: string | null
  customer_id: string | null
  job_type: string | null
  status: string
  address_text: string | null
  scheduled_date: string | null
  scheduled_time_start: string | null
  install_days: number | null
  assigned_sub_id: string | null
  install_google_event_id: string | null
  install_calendar_id: string | null
  completed_at: string | null
  cancelled_at: string | null
  created_by: string
  linked_proposal_id: string | null
  accepted_proposal_id: string | null
}

const ENSURE_JOB_COLUMNS =
  'id, org_id, project_id, customer_id, job_type, status, address_text, scheduled_date, scheduled_time_start, install_days, assigned_sub_id, install_google_event_id, install_calendar_id, completed_at, cancelled_at, created_by, linked_proposal_id, accepted_proposal_id'

function isUniqueViolation(error: { code?: string } | null | undefined): boolean {
  return error?.code === '23505'
}

/**
 * Make sure each job has its automatic trades. Idempotent and safe to call on
 * every page load: it only inserts trades that have never existed (the partial
 * unique index on (job_id, trade) WHERE trade_source='auto' makes a concurrent
 * double-insert a no-op).
 *
 * The primary trade ADOPTS the job's current assignment — sub, date, length and
 * the Google event already sent — so a job scheduled before trades existed keeps
 * its crew and its invite instead of getting a second one.
 *
 * Proposal-detected trades are only added while the job is still ahead of
 * install (never onto a completed/collected job's history). Cancelled jobs get
 * nothing.
 */
export async function ensureJobTrades(
  admin: SupabaseClient,
  orgId: string,
  jobIds: string[]
): Promise<void> {
  const ids = Array.from(new Set(jobIds.filter(Boolean)))
  if (ids.length === 0) return

  // Every open job can be a thousand and more: ids in chunks (a long `.in()` URL fails), each chunk paged, six requests at once.
  let jobsData: EnsureJobRow[]
  let existingData: { job_id: string; trade: string; trade_source: string | null }[]
  try {
    ;[jobsData, existingData] = await Promise.all([
      selectIn<EnsureJobRow>(ids, (part, from, to) => admin.from('production_jobs').select(ENSURE_JOB_COLUMNS).eq('org_id', orgId).in('id', part).order('id').range(from, to)),
      selectIn<{ job_id: string; trade: string; trade_source: string | null }>(ids, (part, from, to) =>
        admin.from('work_orders').select('job_id, trade, trade_source').eq('org_id', orgId).in('job_id', part).not('trade', 'is', null).order('id').range(from, to)
      ),
    ])
  } catch (loadError) {
    console.error('[ensureJobTrades] load failed', loadError)
    return
  }

  const autoTradesByJob = new Map<string, Set<string>>()
  const anyTradeByJob = new Set<string>()
  for (const row of existingData) {
    anyTradeByJob.add(row.job_id)
    if (row.trade_source === 'auto') {
      const set = autoTradesByJob.get(row.job_id) ?? new Set<string>()
      set.add(row.trade)
      autoTradesByJob.set(row.job_id, set)
    }
  }

  const jobs = jobsData.filter((job) => !job.cancelled_at)
  const isDone = (job: EnsureJobRow) => job.status === 'complete' || job.status === 'collected'

  // What each open job sold, for the whole batch at once — this runs on every board load, so it must not cost a query per
  // open job. The order is resolveJobProposalId's: the job's own quote, else the project's most recently accepted one.
  const open = jobs.filter((job) => !isDone(job))
  const projectIds = open.filter((job) => !job.linked_proposal_id && !job.accepted_proposal_id && job.project_id).map((job) => job.project_id as string)
  const accepted = await selectIn<{ id: string; project_id: string }>(Array.from(new Set(projectIds)), (part, from, to) =>
    admin.from('proposals').select('id, project_id').eq('org_id', orgId).in('project_id', part).not('accepted_at', 'is', null).order('accepted_at', { ascending: false }).order('id').range(from, to)
  ).catch((quoteError) => {
    console.error('[ensureJobTrades] quotes failed', quoteError)
    return []
  })
  const latestByProject = new Map<string, string>()
  for (const quote of accepted) if (!latestByProject.has(quote.project_id)) latestByProject.set(quote.project_id, quote.id)
  const proposalIdByJob = new Map<string, string>()
  for (const job of open) {
    const proposalId = job.linked_proposal_id || job.accepted_proposal_id || (job.project_id ? latestByProject.get(job.project_id) : null)
    if (proposalId) proposalIdByJob.set(job.id, proposalId)
  }
  const itemsByProposal = new Map<string, { name: string | null; category: string | null }[]>()
  const proposalIds = Array.from(new Set(Array.from(proposalIdByJob.values())))
  const items = await selectIn<{ proposal_id: string; name: string | null; category: string | null }>(proposalIds, (part, from, to) =>
    // org-scope-ok: proposal ids come from this company's jobs and quotes, read above
    admin.from('proposal_line_items').select('proposal_id, name, category').in('proposal_id', part).order('id').range(from, to)
  ).catch((itemsError) => {
    console.error('[ensureJobTrades] line items failed', itemsError)
    return []
  })
  for (const item of items) {
    const list = itemsByProposal.get(item.proposal_id) ?? []
    list.push(item)
    itemsByProposal.set(item.proposal_id, list)
  }

  const orgTrades = await loadOrgTrades(admin, orgId)
  const inserts: Record<string, unknown>[] = []
  for (const job of jobs) {
    const haveAuto = autoTradesByJob.get(job.id) ?? new Set<string>()
    const primary = primaryTradeForJobType(job.job_type, orgTrades)
    const done = isDone(job)

    const proposalId = proposalIdByJob.get(job.id)
    const sold = !done && proposalId ? detectTradesFromLineItems(itemsByProposal.get(proposalId) ?? [], orgTrades) : []
    // A new, never-booked job may take its crews from the quote alone. A booking on the job is adopted by the primary.
    const booked = Boolean(job.scheduled_date || job.assigned_sub_id || job.install_google_event_id)
    const fromQuote = !anyTradeByJob.has(job.id) && !booked && tradesComeFromQuote(job.job_type, sold, orgTrades)

    // A job with any trade at all already had its primary handled (ops may have
    // replaced it by hand) — only a job with NO trades gets the primary adopted.
    if (!fromQuote && !anyTradeByJob.has(job.id) && !haveAuto.has(primary)) {
      const scheduled = Boolean(job.scheduled_date && job.assigned_sub_id)
      // Only a job that was actually put on the calendar contributes history.
      // A finished job that was never scheduled here would add an empty
      // "pending" roofing row to its history — skip it.
      if (!done || scheduled) {
        const adoptedDays = job.install_days === 2 ? 2 : job.scheduled_date ? 1 : null
        inserts.push({
          ...baseTradeInsert(job, primary, 'auto', orgTrades),
          status: done ? 'completed' : scheduled ? 'scheduled' : 'pending',
          assigned_sub_id: job.assigned_sub_id,
          scheduled_date: job.scheduled_date,
          scheduled_time_start: job.scheduled_time_start,
          install_days: adoptedDays,
          install_google_event_id: job.install_google_event_id,
          install_calendar_id: job.install_calendar_id,
          completed_at: done ? job.completed_at : null,
          crew_link_token: scheduled ? newCrewLinkToken() : null,
        })
      }
    }

    for (const trade of sold) {
      if ((trade === primary && !fromQuote) || haveAuto.has(trade)) continue
      inserts.push({ ...baseTradeInsert(job, trade, 'auto', orgTrades), status: 'pending' })
    }
  }

  // In batches, `defaultToNull: false` so a column one row leaves out keeps its default. A batch is all or nothing, so one
  // unique-index conflict (a concurrent load created that trade first) sends that batch again row by row: no other is lost.
  for (const batch of chunks(inserts, IN_CHUNK)) {
    const { error: batchError } = await admin.from('work_orders').insert(batch, { defaultToNull: false })
    if (!batchError) continue
    for (const row of batch) {
      const { error } = await admin.from('work_orders').insert(row)
      if (error && !isUniqueViolation(error)) {
        console.error('[ensureJobTrades] insert failed', row.job_id, row.trade, error)
      }
    }
  }
}


function baseTradeInsert(
  job: Pick<EnsureJobRow, 'id' | 'org_id' | 'project_id' | 'customer_id' | 'address_text' | 'created_by'>,
  trade: Trade,
  source: 'auto' | 'manual',
  orgTrades: readonly OrgTrade[],
  createdBy?: string
): Record<string, unknown> {
  return {
    org_id: job.org_id,
    job_id: job.id,
    project_id: job.project_id,
    customer_id: job.customer_id,
    work_order_type: 'install',
    trade,
    trade_source: source,
    title: `${tradeLabel(trade, orgTrades)} install`,
    address: job.address_text,
    created_by: createdBy ?? job.created_by,
  }
}

/** Add a trade by hand. Manual trades have no uniqueness — two siding crews is legitimate. */
export async function addManualTrade(
  admin: SupabaseClient,
  orgId: string,
  jobId: string,
  trade: Trade,
  userId: string
): Promise<{ trade: JobTradeRow } | { error: string; status: number }> {
  const { data: job } = await admin
    .from('production_jobs')
    .select('id, org_id, project_id, customer_id, address_text, created_by, cancelled_at')
    .eq('id', jobId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!job) return { error: 'Job not found', status: 404 }
  if (job.cancelled_at) return { error: 'This job is cancelled', status: 400 }
  const orgTrades = await loadOrgTrades(admin, orgId)

  const { data, error } = await admin
    .from('work_orders')
    .insert({ ...baseTradeInsert(job, trade, 'manual', orgTrades, userId), status: 'pending' })
    .select(JOB_TRADE_COLUMNS)
    .single()
  if (error || !data) {
    console.error('[addManualTrade] insert failed', error)
    return { error: 'Failed to add trade', status: 500 }
  }
  return { trade: data as JobTradeRow }
}

/* ------------------------------------------------------------------------ *
 * syncJobScheduleFromTrades — the ONLY writer of the job-level schedule columns
 * ------------------------------------------------------------------------ */

export async function syncJobScheduleFromTrades(
  admin: SupabaseClient,
  orgId: string,
  jobId: string,
  opts: { revertToMaterials?: boolean; /** Who caused it, for the job's history (null = the schedule on its own). */ changedBy?: string | null } = {}
): Promise<DerivedJobSchedule | null> {
  const [{ data: job }, { data: trades }] = await Promise.all([
    admin
      .from('production_jobs')
      .select('id, status, scheduled_date, install_days, assigned_sub_id, started_at')
      .eq('id', jobId)
      .eq('org_id', orgId)
      .maybeSingle(),
    admin
      .from('work_orders')
      .select('trade, status, assigned_sub_id, scheduled_date, install_days')
      .eq('org_id', orgId)
      .eq('job_id', jobId)
      .not('trade', 'is', null),
  ])
  if (!job) return null

  // Taking a booking off sends a scheduled job back a stage: to Material Ordering when it has that step, else to Sold.
  let revertTo: 'materials' | 'sold' = 'materials'
  if (opts.revertToMaterials && job.status === 'scheduled') {
    const { loadMaterialsNeedByIds } = await import('@/lib/job-materials-need')
    const { jobHasMaterialsStep } = await import('@/lib/job-materials-state')
    if (!jobHasMaterialsStep(await loadMaterialsNeedByIds(admin, orgId, [jobId]), jobId)) revertTo = 'sold'
  }
  const derived = deriveJobSchedule(job, (trades || []) as JobTradeRow[], { ...opts, revertTo })
  const update: Record<string, unknown> = {}
  if (derived.scheduled_date !== job.scheduled_date) update.scheduled_date = derived.scheduled_date
  if (derived.install_days !== job.install_days) update.install_days = derived.install_days
  if (derived.assigned_sub_id !== job.assigned_sub_id) {
    update.assigned_sub_id = derived.assigned_sub_id
    if (derived.assigned_sub_id) update.assigned_crew_id = null // in-house crew path retired
  }
  if (derived.status !== job.status) {
    update.status = derived.status
    if (derived.status === 'in_progress' && !job.started_at) update.started_at = new Date().toISOString()
  }
  if (Object.keys(update).length > 0) {
    const { error } = await admin.from('production_jobs').update(update).eq('id', jobId).eq('org_id', orgId)
    if (error) console.error('[syncJobScheduleFromTrades] update failed', jobId, error)
    else if (update.status !== undefined) {
      await recordJobChanges(admin, orgId, jobId, opts.changedBy ?? null, 'schedule', [{ field: 'status', label: 'Status', old: jobStatusWord(job.status), new: jobStatusWord(derived.status) }], opts.changedBy ? null : 'Moved by the crew schedule')
    }
  }
  return derived
}
