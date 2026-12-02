/**
 * Server loaders for the job AI tasks (notes summary, crew briefing). The server reads the job itself — browser-sent
 * context is never trusted — with the same gates the job page's notes use: the category scope (`jobHiddenFrom`) and an
 * org-scoped job row. The door has already checked the task permission (job board) before these run.
 * Prices are never loaded into a crew briefing.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { AiLoaded } from '@/lib/ai/door'
import type { CompanyLine, JobPacketInput, NotesSummaryInput } from '@/lib/ai/tasks'
import { jobHiddenFrom } from '@/lib/category-scope'
import { INDUSTRY_PROFILES } from '@/lib/industry-profiles'
import { buildJobSoldScope } from '@/lib/job-sold-scope'
import { getOrgBrand } from '@/lib/org-brand'
import { loadOrgProfile } from '@/lib/org-profile'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { orgDb } from '@/lib/supabase/org-db'
import { loadJobNotes } from '@/lib/threads/job-notes'

type Profile = Parameters<typeof jobHiddenFrom>[1]

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v)
}

/** The company's own name and its industry profile's one-line description (for the prompt; the name is fenced there). */
export async function companyLine(admin: SupabaseClient, orgId: string): Promise<CompanyLine> {
  const [brand, org] = await Promise.all([getOrgBrand(admin, orgId), loadOrgProfile(admin, orgId)])
  const def = INDUSTRY_PROFILES[org.id]
  return { name: brand.name || 'the company', sector: def?.aiContext ?? def?.description ?? '' }
}

async function loadJobRow(admin: SupabaseClient, profile: Profile, jobId: string) {
  if (!isUuid(jobId)) return null
  if (await jobHiddenFrom(admin, profile, jobId)) return null
  const { data } = await orgDb(admin, profile.org_id)
    .from('production_jobs')
    .select('id, job_type, address_text, project_id, accepted_proposal_id, linked_proposal_id, materials_notes, project:projects(sold_roof_squares, scope_of_work)')
    .eq('id', jobId)
    .maybeSingle()
  return (data as (Record<string, unknown> & { id: string; materials_notes: string | null; project: unknown }) | null) ?? null
}

type NotesProfile = Profile & { id: string; role: string; custom_role_id?: string | null }

/**
 * The newest 10 job notes (Production + Crew, the job page's own reader), oldest first. Price-flagged notes are left out
 * for anyone barred from sales docs (the thread's own `restricted_pricing` rule, lib/threads/visibility.ts).
 */
export async function loadNotesSummaryInput(admin: SupabaseClient, profile: NotesProfile, jobId: string): Promise<AiLoaded<NotesSummaryInput>> {
  const job = await loadJobRow(admin, profile, jobId)
  if (!job) return { notFound: true }
  const barred = await resolveSalesDocAccessBarred(admin, profile.id, profile)
  const notes = (await loadJobNotes(admin, profile.org_id, job.id, { limit: 20 }))
    .filter((n) => !(barred && n.restricted_pricing))
    .slice(0, 10)
    .reverse()
  return {
    input: { company: await companyLine(admin, profile.org_id), notes: notes.map((n) => ({ author: n.author_name, text: n.note, date: n.created_at })) },
    recordIds: [job.id, ...notes.map((n) => n.id)],
  }
}

/** What was sold (`buildJobSoldScope`, names + quantities only), the job's scope and material notes, the newest 3 notes. */
export async function loadJobPacketInput(admin: SupabaseClient, profile: Profile, jobId: string): Promise<AiLoaded<JobPacketInput>> {
  const job = await loadJobRow(admin, profile, jobId)
  if (!job) return { notFound: true }
  const project = (Array.isArray(job.project) ? job.project[0] : job.project) as { scope_of_work?: string | null } | null
  const scope = await buildJobSoldScope({ admin, orgId: profile.org_id, job })
  let proposalScope: string | null = null
  if (scope?.proposal_id) {
    const { data } = await orgDb(admin, profile.org_id).from('proposals').select('scope_of_work, accepted_at').eq('id', scope.proposal_id).maybeSingle()
    const p = data as { scope_of_work: string | null; accepted_at: string | null } | null
    proposalScope = p?.accepted_at ? p.scope_of_work : null
  }
  // A crew briefing is meant to be handed to a crew: price-flagged notes never go into it, whoever asks.
  const notes = (await loadJobNotes(admin, profile.org_id, job.id, { limit: 20 })).filter((n) => !n.restricted_pricing).slice(0, 3)
  return {
    input: {
      company: await companyLine(admin, profile.org_id),
      scopeOfWork: project?.scope_of_work ?? null,
      proposalScope,
      lineItems: (scope?.line_items ?? []).map((l) => ({ quantity: l.quantity, unit: l.unit, name: l.name })),
      materialNotes: job.materials_notes,
      recentNotes: notes.slice().reverse().map((n) => n.note),
    },
    recordIds: [job.id, ...(scope?.proposal_id ? [scope.proposal_id] : []), ...notes.map((n) => n.id)],
  }
}
