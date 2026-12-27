/**
 * The logged-in subcontractor portal (`/subs/jobs`, `/subs/work-orders` and their APIs) reads ONLY through here, with the service
 * client and explicit filters: the sub's own company (its user's org), jobs / work orders assigned to that sub, and the finished rule
 * (lib/crew-link.ts crewAccessClosed: done or cancelled, after the company's grace hours). 2026-12-22, Nathan: "once a job is done the
 * sub shouldn't be able to access their links to that job".
 *
 * Why not the sub's own browser token: the database rules ("Subs can view …", migrations 062 / 063 / 066) did not know about
 * finished work, so a sub could read a finished job's address, customer, notes and files straight from the REST API. Those rules are
 * dropped by migration 202612220200_sub_portal_server_reads.sql; this file is the one door that replaces them (it was also KR-128:
 * every page and its API ran the same query twice).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { crewAccessClosedMany, crewAccessClosedNow, loadCrewLinkGraceHours } from '@/lib/crew-link'
import { orgDb } from '@/lib/supabase/org-db'

export type SubPortalSub = { subId: string; orgId: string; companyName: string | null }

/** The sub company a signed-in person logs in for (`sub_contractors.user_id`), only inside their own company. Null = not a sub. */
export async function loadSubForUser(admin: SupabaseClient, profile: { id: string; org_id: string }): Promise<SubPortalSub | null> {
  const { data } = await orgDb(admin, profile.org_id).from('sub_contractors').select('id, org_id, company_name').eq('user_id', profile.id).limit(1)
  const row = ((data ?? []) as Array<{ id: string; org_id: string; company_name: string | null }>)[0]
  return row ? { subId: row.id, orgId: row.org_id, companyName: row.company_name } : null
}

export type SubJobListItem = {
  id: string
  job_number: string
  job_type: string
  status: string
  address_text: string
  scheduled_date: string | null
  scheduled_time_start: string | null
  estimated_duration_hours: number | null
  customer_name: string | null
  customer_phone: string | null
  scope_of_work: string | null
  product_summary: string | null
}

type Rel<T> = T | T[] | null | undefined
const one = <T>(v: Rel<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

/** A sub never reads the office's money word: a paid job is simply a finished one to them. */
const subStatus = (status: string) => (status === 'collected' ? 'complete' : status)

/**
 * The sub's open jobs (scheduled / in progress / complete still inside the grace), soonest first. Finished jobs are left out.
 * Collected is listed like complete: a prepaid job turns Collected the moment the sub completes it and must not vanish then.
 */
export async function loadSubJobs(admin: SupabaseClient, sub: SubPortalSub): Promise<SubJobListItem[]> {
  const query = () => orgDb(admin, sub.orgId)
    .from('production_jobs')
    .select('id, job_number, job_type, status, completed_at, cancelled_at, address_text, scheduled_date, scheduled_time_start, estimated_duration_hours, customer:customers(name, phone), project:projects(scope_of_work, product_summary)')
    .eq('assigned_sub_id', sub.subId)
    .order('scheduled_date', { ascending: true })
  // Finished jobs are read only back to the grace window: years of them would fill the database's 1,000-row answer and push out the newest.
  const grace = await loadCrewLinkGraceHours(admin, sub.orgId)
  const [open, done] = await Promise.all([
    query().in('status', ['scheduled', 'in_progress']),
    grace > 0 ? query().in('status', ['complete', 'collected']).gte('completed_at', new Date(Date.now() - grace * 3_600_000).toISOString()) : Promise.resolve({ data: [], error: null }),
  ])
  if (open.error) throw open.error
  if (done.error) throw done.error
  // Soonest first across both reads; no date last, as the database orders it.
  const day = (j: any) => String(j.scheduled_date ?? '9999')
  const rows = [...((open.data ?? []) as any[]), ...((done.data ?? []) as any[])].sort((a, b) => day(a).localeCompare(day(b)))
  const closed = await crewAccessClosedMany(admin, sub.orgId, rows.map((j) => ({ jobStatus: j.status, jobCompletedAt: j.completed_at, jobCancelledAt: j.cancelled_at })))
  return rows
    .filter((_, i) => !closed[i])
    .map((job) => {
      const customer = one<{ name?: string | null; phone?: string | null }>(job.customer)
      const project = one<{ scope_of_work?: string | null; product_summary?: string | null }>(job.project)
      return {
        id: job.id,
        job_number: job.job_number,
        job_type: job.job_type,
        status: subStatus(job.status),
        address_text: job.address_text ?? '',
        scheduled_date: job.scheduled_date,
        scheduled_time_start: job.scheduled_time_start,
        estimated_duration_hours: job.estimated_duration_hours,
        customer_name: customer?.name ?? null,
        customer_phone: customer?.phone ?? null,
        scope_of_work: project?.scope_of_work ?? null,
        product_summary: project?.product_summary ?? null,
      }
    })
}

/** One job for the sub's detail page: 'not_found' (not theirs / not in their company), 'finished', or the detail. */
export async function loadSubJobDetail(admin: SupabaseClient, sub: SubPortalSub, jobId: string) {
  const db = orgDb(admin, sub.orgId)
  const { data: job } = await db
    .from('production_jobs')
    .select('id, org_id, job_number, job_type, status, completed_at, cancelled_at, address_text, scheduled_date, scheduled_time_start, scheduled_time_end, estimated_duration_hours, permit_required, permit_number, permit_status, special_instructions, job_packet_pdf_path, project_id, customer:customers(name, phone, email), project:projects(scope_of_work, product_summary)')
    .eq('id', jobId)
    .eq('assigned_sub_id', sub.subId)
    .maybeSingle()
  const j = job as any
  if (!j) return { kind: 'not_found' as const }
  if (await crewAccessClosedNow(admin, sub.orgId, { jobStatus: j.status, jobCompletedAt: j.completed_at, jobCancelledAt: j.cancelled_at })) return { kind: 'finished' as const }

  // Accepted quote lines of the job's project (names and counts; no price is selected).
  let lineItems: Array<{ id: string; name: string; description: string | null; category: string; quantity: number; unit: string }> = []
  if (j.project_id) {
    const { data: proposals } = await db.from('proposals').select('id').eq('project_id', j.project_id).not('accepted_at', 'is', null).limit(1)
    const proposalId = ((proposals ?? []) as Array<{ id: string }>)[0]?.id
    if (proposalId) {
      const { data: items } = await db.from('proposal_line_items').select('id, name, description, category, quantity, unit').eq('proposal_id', proposalId).order('sort_order')
      lineItems = (items ?? []) as typeof lineItems
    }
  }
  const { data: notes } = await db.from('production_job_notes').select('id, note, created_at').eq('job_id', j.id).eq('share_with_sub', true).order('created_at', { ascending: false }).limit(10)
  // Files on the job or its project that are shared with subs or are final photos (the old database rule, now here).
  const owners = j.project_id ? `job_id.eq.${j.id},project_id.eq.${j.project_id}` : `job_id.eq.${j.id}`
  const { data: files } = await db
    .from('files')
    .select('id, file_name, storage_path, photo_tag, mime_type, created_at')
    .or(owners)
    .or('share_with_sub.eq.true,photo_tag.like.final_%')
    .order('created_at', { ascending: false })
  const customer = one<{ name?: string | null; phone?: string | null }>(j.customer)
  const project = one<{ scope_of_work?: string | null; product_summary?: string | null }>(j.project)
  return {
    kind: 'ok' as const,
    job: {
      id: j.id as string,
      org_id: j.org_id as string,
      job_number: j.job_number,
      job_type: j.job_type,
      status: subStatus(j.status),
      address_text: j.address_text,
      scheduled_date: j.scheduled_date,
      scheduled_time_start: j.scheduled_time_start,
      scheduled_time_end: j.scheduled_time_end,
      estimated_duration_hours: j.estimated_duration_hours,
      permit_required: j.permit_required,
      permit_number: j.permit_number,
      permit_status: j.permit_status,
      special_instructions: j.special_instructions,
      job_packet_pdf_path: j.job_packet_pdf_path,
      customer_name: customer?.name ?? null,
      customer_phone: customer?.phone ?? null,
      scope_of_work: project?.scope_of_work ?? null,
      product_summary: project?.product_summary ?? null,
      line_items: lineItems,
      notes: (notes ?? []) as Array<{ id: string; note: string; created_at: string }>,
      files: (files ?? []) as Array<{ id: string; file_name: string; storage_path: string; photo_tag: string | null; mime_type: string; created_at: string }>,
    },
  }
}

/** The sub's work orders (never service visits): finished ones stay as a record with no address, customer, notes or description. */
export async function loadSubWorkOrders(admin: SupabaseClient, sub: SubPortalSub, serviceVisitType: string) {
  const db = orgDb(admin, sub.orgId)
  const { data: workOrders, error } = await db
    .from('work_orders')
    .select('id, work_order_number, work_order_type, status, priority, title, description, address, city, state, zip, scheduled_date, scheduled_time_start, estimated_hours, materials, completion_notes, sub_completion_notes, completed_at, job_id, customer:customers(name, phone)')
    .eq('assigned_sub_id', sub.subId)
    .neq('work_order_type', serviceVisitType)
    .order('scheduled_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false })
  if (error) console.error('[sub-portal] work orders failed', error)
  const rows = (workOrders ?? []) as any[]
  const ids = rows.map((wo) => wo.id as string)
  const photoCounts: Record<string, { work_done: number; cleanup: number }> = {}
  if (ids.length > 0) {
    const { data: photos } = await db.from('work_order_photos').select('work_order_id, photo_type').in('work_order_id', ids)
    for (const p of (photos ?? []) as Array<{ work_order_id: string; photo_type: string }>) {
      const c = (photoCounts[p.work_order_id] ??= { work_done: 0, cleanup: 0 })
      if (p.photo_type === 'work_done') c.work_done++
      else if (p.photo_type === 'cleanup') c.cleanup++
    }
  }
  const jobIds = Array.from(new Set(rows.map((wo) => wo.job_id).filter((x): x is string => !!x)))
  const jobs = new Map<string, { status: string | null; completed_at: string | null; cancelled_at: string | null }>()
  if (jobIds.length > 0) {
    const { data: jobRows } = await db.from('production_jobs').select('id, status, completed_at, cancelled_at').in('id', jobIds)
    for (const j of (jobRows ?? []) as Array<{ id: string; status: string | null; completed_at: string | null; cancelled_at: string | null }>) jobs.set(j.id, j)
  }
  const closed = await crewAccessClosedMany(admin, sub.orgId, rows.map((wo) => {
    const j = wo.job_id ? jobs.get(wo.job_id) : undefined
    return { status: wo.status, completedAt: wo.completed_at, jobStatus: j?.status ?? null, jobCompletedAt: j?.completed_at ?? null, jobCancelledAt: j?.cancelled_at ?? null }
  }))
  return rows.map((wo, i) => {
    const counts = photoCounts[wo.id] || { work_done: 0, cleanup: 0 }
    const base = {
      id: wo.id as string,
      work_order_number: wo.work_order_number as string,
      work_order_type: wo.work_order_type as string,
      status: wo.status as string,
      priority: wo.priority as string,
      scheduled_date: wo.scheduled_date as string | null,
      scheduled_time_start: wo.scheduled_time_start as string | null,
      estimated_hours: wo.estimated_hours as number | null,
      completed_at: wo.completed_at as string | null,
      photo_counts: counts,
    }
    if (closed[i]) {
      return { ...base, title: '', description: null, address: null, city: null, state: null, zip: null, full_address: '', materials: null, completion_notes: null, sub_completion_notes: null, job_id: null, customer_name: null, customer_phone: null, finished: true }
    }
    const customer = one<{ name?: string | null; phone?: string | null }>(wo.customer)
    return {
      ...base,
      title: wo.title as string,
      description: wo.description as string | null,
      address: wo.address as string | null,
      city: wo.city as string | null,
      state: wo.state as string | null,
      zip: wo.zip as string | null,
      full_address: [wo.address, wo.city, wo.state, wo.zip].filter(Boolean).join(', '),
      materials: wo.materials as unknown[] | null,
      completion_notes: wo.completion_notes as string | null,
      sub_completion_notes: wo.sub_completion_notes as string | null,
      job_id: wo.job_id as string | null,
      customer_name: customer?.name ?? null,
      customer_phone: customer?.phone ?? null,
    }
  })
}
