import type { SupabaseClient } from '@supabase/supabase-js'
import {
  resolveProposalMeasuredSquares,
  resolveProposalSoldRoofSquares,
  resolveProposalWastePercent,
} from '@/lib/sold-roof-squares'
import { selectIn } from '@/lib/supabase-fetch-all-pages'

type JobLike = {
  project_id?: string | null
  accepted_proposal_id?: string | null
  linked_proposal_id?: string | null
  sold_squares?: number | null
  measured_squares?: number | null
  sold_waste_percent?: number | null
}

type ProposalRow = {
  id: string
  project_id: string | null
  accepted_at: string | null
  sold_squares?: number | null
  measured_squares?: number | null
  sold_waste_percent?: number | null
}

type ProposalLineItemRow = {
  proposal_id: string
  category: string | null
  name: string | null
  description: string | null
  unit: string | null
  quantity: number | null
  is_adder: boolean | null
}

export async function enrichOpsJobsWithSoldSquares(
  supabase: SupabaseClient,
  orgId: string,
  jobs: Array<JobLike & Record<string, unknown>>
) {
  const explicitProposalIds = Array.from(
    new Set(
      jobs
        .map((job) => job.linked_proposal_id || job.accepted_proposal_id)
        .filter((value): value is string => Boolean(value))
    )
  )
  const projectIds = Array.from(
    new Set(jobs.map((job) => job.project_id).filter((value): value is string => Boolean(value)))
  )
  if (projectIds.length === 0 && explicitProposalIds.length === 0) return

  // The proposals the jobs name, and every accepted proposal on their projects (newest first, so the first one seen is the latest).
  const accepted = async (columns: string) => {
    const rows = (column: 'id' | 'project_id', ids: string[]) =>
      selectIn<ProposalRow>(ids, (chunk, from, to) =>
        supabase.from('proposals').select(columns).eq('org_id', orgId).in(column, chunk).not('accepted_at', 'is', null).order('accepted_at', { ascending: false }).order('id').range(from, to)
      )
    const [named, onProjects] = await Promise.all([rows('id', explicitProposalIds), rows('project_id', projectIds)])
    return { named, onProjects }
  }
  const found = await accepted('id, project_id, accepted_at, sold_squares, measured_squares, sold_waste_percent')
    .catch(() => accepted('id, project_id, accepted_at'))
    .catch(() => null)
  if (!found) return

  const byId = new Map<string, ProposalRow>()
  const latestByProject = new Map<string, ProposalRow>()
  for (const proposal of [...found.onProjects, ...found.named]) byId.set(proposal.id, proposal)
  for (const proposal of found.onProjects) if (proposal.project_id && !latestByProject.has(proposal.project_id)) latestByProject.set(proposal.project_id, proposal)
  if (byId.size === 0) return

  // Load line items for every proposal we might attach to a job. Using only "latest per project" misses rows
  // when accepted_proposal_id / linked_proposal_id points at an older accepted proposal than latestByProject.
  const proposalIds = Array.from(byId.keys())
  const lineItemsByProposal = new Map<string, ProposalLineItemRow[]>()

  // In the quote's own order: measured squares and waste come from the first line that states them. Lines that cannot be read = none.
  const lineItems = await selectIn<ProposalLineItemRow>(proposalIds, (chunk, from, to) =>
    supabase.from('proposal_line_items').select('proposal_id, category, name, description, unit, quantity, is_adder').in('proposal_id', chunk).order('sort_order').order('id').range(from, to)
  ).catch(() => [] as ProposalLineItemRow[])
  for (const row of lineItems) {
    const existing = lineItemsByProposal.get(row.proposal_id)
    if (existing) existing.push(row)
    else lineItemsByProposal.set(row.proposal_id, [row])
  }

  for (const job of jobs) {
    const explicitProposalId = job.linked_proposal_id || job.accepted_proposal_id
    const proposal =
      (explicitProposalId ? byId.get(explicitProposalId) : null) ||
      (job.project_id ? latestByProject.get(job.project_id) : null)
    if (!proposal) continue

    const proposalLineItems = lineItemsByProposal.get(proposal.id) || []
    job.sold_squares = resolveProposalSoldRoofSquares(proposal, proposalLineItems)
    job.measured_squares = resolveProposalMeasuredSquares(proposal, proposalLineItems)
    job.sold_waste_percent = resolveProposalWastePercent(proposal, proposalLineItems)
  }
}

type JobForMeasureFallback = JobLike & {
  job_type?: string | null
  project?: unknown
}

function boardProjectRow(job: JobForMeasureFallback): {
  sold_roof_squares?: number | null
  opportunity_id?: string | null
} | null {
  const p = job.project
  if (p == null) return null
  const row = Array.isArray(p) ? p[0] : p
  if (!row || typeof row !== 'object') return null
  return row as { sold_roof_squares?: number | null; opportunity_id?: string | null }
}

/**
 * When proposal enrichment + project.sold_roof_squares both miss, use latest
 * roof_measurements.total_squares (by project_id or opportunity_id) so board cards match reality.
 */
export async function enrichOpsJobsWithMeasureSoldSquaresFallback(
  supabase: SupabaseClient,
  orgId: string,
  jobs: Array<JobForMeasureFallback & Record<string, unknown>>
) {
  const needing: JobForMeasureFallback[] = []
  for (const job of jobs) {
    if (job.job_type !== 'roofing') continue
    const enriched = typeof job.sold_squares === 'number' && job.sold_squares > 0
    const proj = boardProjectRow(job)
    const legacy =
      proj &&
      proj.sold_roof_squares != null &&
      Number(proj.sold_roof_squares) > 0
    if (!enriched && !legacy) needing.push(job)
  }
  if (needing.length === 0) return

  const projectIds = Array.from(
    new Set(needing.map((j) => j.project_id).filter(Boolean) as string[])
  )
  const opportunityIds = Array.from(
    new Set(
      needing
        .map((j) => boardProjectRow(j)?.opportunity_id)
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
    )
  )

  // Newest first, so the first one seen for a project or a deal is its latest.
  const latest = async (column: 'project_id' | 'opportunity_id', ids: string[]) => {
    const rows = await selectIn<{ project_id: string | null; opportunity_id: string | null; total_squares: number | string }>(ids, (chunk, from, to) =>
      supabase.from('roof_measurements').select('project_id, opportunity_id, total_squares, updated_at').eq('org_id', orgId).in(column, chunk).not('total_squares', 'is', null).gt('total_squares', 0).order('updated_at', { ascending: false }).order('id').range(from, to)
    )
    const by = new Map<string, number>()
    for (const row of rows) {
      const ts = Number(row.total_squares)
      const key = row[column]
      if (key && Number.isFinite(ts) && ts > 0 && !by.has(key)) by.set(key, Math.round(ts * 100) / 100)
    }
    return by
  }
  const maps = await Promise.all([latest('project_id', projectIds), latest('opportunity_id', opportunityIds)]).catch(() => null)
  if (!maps) return
  const [byProject, byOpp] = maps

  for (const job of needing) {
    const fromProject = job.project_id ? byProject.get(job.project_id) : undefined
    const oppId = boardProjectRow(job)?.opportunity_id
    const fromOpp = oppId ? byOpp.get(oppId) : undefined
    const sq = fromProject ?? fromOpp
    if (sq == null) continue
    job.sold_squares = sq
    ;(job as { sold_squares_from_measure?: boolean }).sold_squares_from_measure = true
  }
}
