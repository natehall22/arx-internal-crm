import { pathInOrg } from '@/lib/files/storage-path-guard'
import { createServiceClient } from '@/lib/supabase/service'
import { isCostFile } from '@/lib/files/cost-files'
import { FILES_BUCKET, safeUploadFilename } from '@/lib/files/storage'
import { isMissingColumn } from '@/lib/supabase/errors'
import { SCAN_VALUE_KEYS, rowHasContent } from '@/lib/lidar-measure-ingest'
import { keepStoredReference } from '@/lib/siding-order-reference'

export type MeasureContext = {
  orgId: string
  opportunityId: string
  jobId: string | null
}

// Measuring is an ops-level task — reps should not be entering measurements.
// Matches the same role set as canAccessJobBoard in lib/permissions.ts.
const MEASURE_ALLOWED_ROLES = new Set(['admin', 'owner', 'operations'])

export function canAccessOpportunityMeasure(profile: { id: string; role: string }, _subject: Record<string, unknown>): boolean {
  return MEASURE_ALLOWED_ROLES.has(profile.role)
}

function numberOrZero(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

function intOrZero(value: unknown): number {
  return Math.round(numberOrZero(value))
}

/** The page was opened before a scan or another save changed the report. The person reloads; nothing was written. */
export class ExteriorMeasureConflictError extends Error {
  readonly status = 409
  constructor(message = 'This measure changed since you opened it (a new scan or another save). Reload to see the latest, then make your change again.') {
    super(message)
    this.name = 'ExteriorMeasureConflictError'
  }
}

export function exteriorMeasureErrorStatus(error: unknown): number {
  if (error instanceof ExteriorMeasureConflictError) return 409
  return 500
}

export function exteriorMeasureErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message
  }
  return fallback
}

function one<T>(value: T | T[] | null | undefined): T | null {
  if (value == null) return null
  return Array.isArray(value) ? value[0] ?? null : value
}

async function findLatestJobForOpportunity(
  supabase: ReturnType<typeof createServiceClient>,
  orgId: string,
  opportunityId: string
) {
  const { data: projects } = await supabase
    .from('projects')
    .select('id')
    .eq('org_id', orgId)
    .eq('opportunity_id', opportunityId)

  const projectIds = (projects || []).map((project) => project.id).filter(Boolean)
  if (projectIds.length === 0) return null

  const { data: job } = await supabase
    .from('production_jobs')
    .select('id, job_number')
    .eq('org_id', orgId)
    .in('project_id', projectIds)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  return job
}

async function resolveOpportunityIdForJob(
  supabase: ReturnType<typeof createServiceClient>,
  orgId: string,
  job: {
    project_id: string
    address_text: string
    accepted_proposal_id?: string | null
    linked_proposal_id?: string | null
    project?: { opportunity_id?: string | null } | { opportunity_id?: string | null }[] | null
  }
): Promise<string | null> {
  const project = one(job.project)
  if (project?.opportunity_id) return project.opportunity_id

  const proposalId = job.linked_proposal_id || job.accepted_proposal_id || null
  if (proposalId) {
    const { data: proposal } = await supabase
      .from('proposals')
      .select('opportunity_id')
      .eq('org_id', orgId)
      .eq('id', proposalId)
      .maybeSingle()
    if (proposal?.opportunity_id) return proposal.opportunity_id
  }

  if (job.project_id) {
    const { data: proposal } = await supabase
      .from('proposals')
      .select('opportunity_id')
      .eq('org_id', orgId)
      .eq('project_id', job.project_id)
      .not('opportunity_id', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (proposal?.opportunity_id) return proposal.opportunity_id
  }

  if (job.address_text) {
    const { data: contract } = await supabase
      .from('order_form_contracts')
      .select('opportunity_id')
      .eq('org_id', orgId)
      .eq('project_address', job.address_text)
      .eq('status', 'completed')
      .not('opportunity_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (contract?.opportunity_id) return contract.opportunity_id

    const { data: opportunity } = await supabase
      .from('opportunities')
      .select('id')
      .eq('org_id', orgId)
      .eq('address_text', job.address_text)
      .limit(1)
      .maybeSingle()
    if (opportunity?.id) return opportunity.id
  }

  return null
}

export async function resolveOpportunityMeasureContext(
  supabase: ReturnType<typeof createServiceClient>,
  orgId: string,
  opportunityId: string
): Promise<(MeasureContext & { subject: Record<string, unknown> }) | null> {
  const { data: opportunity } = await supabase
    .from('opportunities')
    .select('id, org_id, address_text, owner_user_id, setter_user_id, customers(id, name, phone, email), leads(id, homeowner_name, phone, email, owner_user_id, closer_user_id)')
    .eq('id', opportunityId)
    .eq('org_id', orgId)
    .single()

  if (!opportunity) return null

  const job = await findLatestJobForOpportunity(supabase, orgId, opportunityId)

  return {
    orgId,
    opportunityId,
    jobId: job?.id || null,
    subject: { ...opportunity, job },
  }
}

export async function resolveJobMeasureContext(
  supabase: ReturnType<typeof createServiceClient>,
  orgId: string,
  jobId: string
): Promise<(MeasureContext & { subject: Record<string, unknown> }) | null> {
  const { data: job, error } = await supabase
    .from('production_jobs')
    .select('id, org_id, job_number, address_text, project_id, accepted_proposal_id, linked_proposal_id, customer:customers(id, name, phone, email), project:projects(id, opportunity_id, leads(id, homeowner_name, phone, email))')
    .eq('id', jobId)
    .eq('org_id', orgId)
    .single()

  if (error || !job) return null

  const opportunityId = await resolveOpportunityIdForJob(supabase, orgId, job)
  if (!opportunityId) return null

  return {
    orgId,
    opportunityId,
    jobId: job.id,
    subject: job,
  }
}

export async function loadExteriorMeasure(
  supabase: ReturnType<typeof createServiceClient>,
  context: MeasureContext
) {
  const { data: report, error: reportError } = await supabase
    .from('job_measure_reports')
    .select('*')
    .eq('org_id', context.orgId)
    .eq('opportunity_id', context.opportunityId)
    .maybeSingle()

  if (reportError) throw reportError
  if (!report) return { report: null, elevations: [], photos: [] }

  const [{ data: elevations, error: elevationsError }, { data: openings, error: openingsError }, { data: photos, error: photosError }] =
    await Promise.all([
      supabase
        .from('job_measure_elevations')
        .select('*')
        .eq('org_id', context.orgId)
        .eq('report_id', report.id)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true }),
      supabase
        .from('job_measure_openings')
        .select('*')
        .eq('org_id', context.orgId)
        .eq('report_id', report.id)
        .order('created_at', { ascending: true }),
      supabase
        .from('job_measure_photos')
        .select('*')
        .eq('org_id', context.orgId)
        .eq('report_id', report.id)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: false }),
    ])

  if (elevationsError) throw elevationsError
  if (openingsError) throw openingsError
  if (photosError) throw photosError

  const openingsByElevation = new Map<string, any[]>()
  for (const opening of openings || []) {
    const list = openingsByElevation.get(opening.elevation_id) || []
    list.push(opening)
    openingsByElevation.set(opening.elevation_id, list)
  }

  const photosWithUrls = await Promise.all(
    (photos || []).map(async (photo) => {
      if (isCostFile(photo) || !pathInOrg(photo.storage_path, context.orgId)) return { ...photo, url: null }
      const { data: signed } = await supabase.storage
        .from(FILES_BUCKET)
        .createSignedUrl(photo.storage_path, 60 * 60 * 24 * 7)
      return {
        ...photo,
        url: signed?.signedUrl ?? null,
      }
    })
  )

  return {
    report,
    elevations: (elevations || []).map((elevation) => ({
      ...elevation,
      openings: openingsByElevation.get(elevation.id) || [],
    })),
    photos: photosWithUrls,
  }
}

const sameInstant = (a: unknown, b: unknown) => {
  if (a == null || b == null) return a == null && b == null
  const x = new Date(String(a)).getTime()
  const y = new Date(String(b)).getTime()
  return Number.isFinite(x) && Number.isFinite(y) ? x === y : String(a) === String(b)
}

/** Stored numerics may come back as 10 or "10.00": compare numbers as numbers, blank and null alike. */
const sameVal = (a: unknown, b: unknown) => {
  const x = a == null ? '' : String(a)
  const y = b == null ? '' : String(b)
  if (x === y) return true
  return x !== '' && y !== '' && Number.isFinite(Number(x)) && Number.isFinite(Number(y)) && Number(x) === Number(y)
}

const OPENING_COMPARE_KEYS = ['opening_type', 'label', 'quantity', 'width_ft', 'height_ft', 'notes'] as const

/**
 * Saves what the web page has. Walls the page did not send are NEVER removed implicitly (a scan can land while the page
 * is open): only ids in `deleted_elevation_ids` are deleted. When the page sends the versions it loaded
 * (`expected_report_updated_at`, each wall's `updated_at`) and something changed since, nothing is written and a
 * conflict is raised so the person reloads. An old page that sends no versions saves as before, minus the deletes.
 */
export async function saveExteriorMeasure(args: {
  supabase: ReturnType<typeof createServiceClient>
  context: MeasureContext
  authUserId: string
  body: any
}) {
  const { supabase, context, authUserId, body } = args
  const incomingReport = body?.report || {}
  const incomingElevations = Array.isArray(body?.elevations) ? body.elevations : []
  const deletedIds: string[] = Array.isArray(body?.deleted_elevation_ids)
    ? body.deleted_elevation_ids.filter((id: unknown): id is string => typeof id === 'string')
    : []
  const checksVersion = !!body && Object.prototype.hasOwnProperty.call(body, 'expected_report_updated_at')
  const now = new Date().toISOString()

  const { data: existingReport, error: existingError } = await supabase
    .from('job_measure_reports')
    .select('id, updated_at, notes')
    .eq('org_id', context.orgId)
    .eq('opportunity_id', context.opportunityId)
    .maybeSingle()

  if (existingError) throw existingError

  // The page's idea of "this report" must still be the stored one (created by a scan meanwhile, or changed since).
  if (checksVersion && !sameInstant(body.expected_report_updated_at, existingReport?.updated_at ?? null)) {
    throw new ExteriorMeasureConflictError()
  }

  const [{ data: existingElevations, error: elevationsLoadError }, { data: existingOpenings, error: openingsLoadError }] = existingReport
    ? await Promise.all([
        supabase.from('job_measure_elevations').select('*').eq('org_id', context.orgId).eq('report_id', existingReport.id),
        supabase.from('job_measure_openings').select('*').eq('org_id', context.orgId).eq('report_id', existingReport.id),
      ])
    : [{ data: [], error: null }, { data: [], error: null }]
  if (elevationsLoadError) throw elevationsLoadError
  if (openingsLoadError) throw openingsLoadError
  const existingById = new Map<string, any>((existingElevations || []).map((row: any) => [row.id, row]))
  const existingOpeningById = new Map<string, any>((existingOpenings || []).map((row: any) => [row.id, row]))

  // Every wall the page loaded must be unchanged before anything is written.
  for (const elevation of incomingElevations) {
    const row = typeof elevation?.id === 'string' ? existingById.get(elevation.id) : null
    if (row && checksVersion && elevation.updated_at !== undefined && !sameInstant(elevation.updated_at, row.updated_at ?? null)) {
      throw new ExteriorMeasureConflictError()
    }
  }

  const reportPayload = {
    org_id: context.orgId,
    opportunity_id: context.opportunityId,
    job_id: context.jobId,
    measure_kind: ['roof', 'siding', 'windows', 'gutters_soffit_fascia', 'full_exterior'].includes(incomingReport.measure_kind)
      ? incomingReport.measure_kind
      : 'siding',
    status: ['draft', 'reviewed', 'final'].includes(incomingReport.status) ? incomingReport.status : 'draft',
    report_title: String(incomingReport.report_title || 'Exterior Measure Report').slice(0, 160),
    waste_percent: numberOrZero(incomingReport.waste_percent ?? 10),
    // The measured-vs-ordered line (siding-order-reference) is written by the order, never typed: a save keeps it.
    notes: keepStoredReference(typeof incomingReport.notes === 'string' ? incomingReport.notes : null, existingReport?.notes),
    updated_by: authUserId,
    updated_at: now,
    ...(existingReport ? {} : { created_by: authUserId }),
  }

  let report: any
  if (existingReport) {
    // Compare-and-set on the version just read: a scan that lands now makes this match nothing instead of being overwritten.
    let update = supabase
      .from('job_measure_reports')
      .update(reportPayload)
      .eq('id', existingReport.id)
      .eq('org_id', context.orgId)
    update = existingReport.updated_at ? update.eq('updated_at', existingReport.updated_at) : update.is('updated_at', null)
    const { data: updatedRows, error: reportError } = await update.select('*')
    if (reportError) throw reportError
    if (!updatedRows || updatedRows.length === 0) throw new ExteriorMeasureConflictError()
    report = updatedRows[0]
  } else {
    const { data: created, error: reportError } = await supabase.from('job_measure_reports').insert(reportPayload).select('*').single()
    if (reportError) {
      // A scan created the report between the check and the insert (one report per opportunity).
      if (reportError.code === '23505') throw new ExteriorMeasureConflictError()
      throw reportError
    }
    report = created
  }

  const keptElevationIds = new Set<string>()
  for (let index = 0; index < incomingElevations.length; index += 1) {
    const elevation = incomingElevations[index] || {}
    const previous = typeof elevation.id === 'string' ? existingById.get(elevation.id) : null
    const elevationId = previous ? previous.id : crypto.randomUUID()
    const elevationPayload: Record<string, unknown> = {
      id: elevationId,
      org_id: context.orgId,
      report_id: report.id,
      opportunity_id: context.opportunityId,
      job_id: context.jobId,
      elevation_name: String(elevation.elevation_name || `Elevation ${index + 1}`).slice(0, 80),
      sort_order: index,
      wall_width_ft: numberOrZero(elevation.wall_width_ft),
      wall_height_ft: numberOrZero(elevation.wall_height_ft),
      gable_width_ft: numberOrZero(elevation.gable_width_ft),
      gable_height_ft: numberOrZero(elevation.gable_height_ft),
      waste_percent:
        elevation.waste_percent === null || elevation.waste_percent === ''
          ? null
          : numberOrZero(elevation.waste_percent ?? report.waste_percent),
      soffit_depth_ft: numberOrZero(elevation.soffit_depth_ft),
      soffit_length_ft: numberOrZero(elevation.soffit_length_ft),
      fascia_lf: numberOrZero(elevation.fascia_lf),
      gutter_lf: numberOrZero(elevation.gutter_lf),
      starter_strip_lf: numberOrZero(elevation.starter_strip_lf),
      j_channel_lf: numberOrZero(elevation.j_channel_lf),
      inside_corners: intOrZero(elevation.inside_corners),
      outside_corners: intOrZero(elevation.outside_corners),
      notes: typeof elevation.notes === 'string' ? elevation.notes : null,
      updated_at: now,
    }

    const incomingOpenings: any[] = Array.isArray(elevation.openings) ? elevation.openings : []
    const openingPayloads = incomingOpenings.map((opening) => {
      const openingId =
        typeof opening?.id === 'string' && existingOpeningById.get(opening.id)?.elevation_id === elevationId
          ? opening.id
          : crypto.randomUUID()
      return {
        id: openingId,
        org_id: context.orgId,
        report_id: report.id,
        elevation_id: elevationId,
        opportunity_id: context.opportunityId,
        job_id: context.jobId,
        opening_type: ['window', 'door', 'garage_door', 'other'].includes(opening?.opening_type)
          ? opening.opening_type
          : 'window',
        label: typeof opening?.label === 'string' ? opening.label.slice(0, 80) : null,
        quantity: Math.max(1, intOrZero(opening?.quantity || 1)),
        width_ft: numberOrZero(opening?.width_ft),
        height_ft: numberOrZero(opening?.height_ft),
        notes: typeof opening?.notes === 'string' ? opening.notes : null,
      }
    })

    // A person changed this wall (or typed a new one): a later scan must wait for their decision (see lidar-measure-ingest).
    const previousOpenings = (existingOpenings || []).filter((o: any) => o.elevation_id === elevationId)
    const changed = previous
      ? ['waste_percent', 'notes', ...SCAN_VALUE_KEYS].some((k) => !sameVal(previous[k], (elevationPayload as any)[k])) ||
        previousOpenings.length !== openingPayloads.length ||
        openingPayloads.some((o) => {
          const old = existingOpeningById.get(o.id)
          return !old || OPENING_COMPARE_KEYS.some((k) => !sameVal(old[k], (o as any)[k]))
        })
      : rowHasContent(elevationPayload, openingPayloads.length)
    if (changed) elevationPayload.hand_edited_at = now
    // A rename alone keeps the badge (numbers untouched) but a later scan must still ask before taking the wall.
    if (previous && String(previous.elevation_name ?? '') !== String(elevationPayload.elevation_name)) elevationPayload.renamed_at = now

    let elevationError: { code?: string; message?: string } | null = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      ;({ error: elevationError } = await supabase.from('job_measure_elevations').upsert(elevationPayload, { onConflict: 'id' }))
      const missing = (['hand_edited_at', 'renamed_at'] as const).find((c) => c in elevationPayload && isMissingColumn(elevationError, c))
      if (!elevationError || !missing) break
      delete elevationPayload[missing] // migration not applied yet: save without the mark
    }
    if (elevationError) throw elevationError
    keptElevationIds.add(elevationId)

    const keptOpeningIds: string[] = []
    for (const openingPayload of openingPayloads) {
      const { error: openingError } = await supabase.from('job_measure_openings').upsert(openingPayload, { onConflict: 'id' })
      if (openingError) throw openingError
      keptOpeningIds.push(openingPayload.id)
    }

    let deleteOpenings = supabase
      .from('job_measure_openings')
      .delete()
      .eq('org_id', context.orgId)
      .eq('elevation_id', elevationId)
    if (keptOpeningIds.length > 0) deleteOpenings = deleteOpenings.not('id', 'in', `(${keptOpeningIds.join(',')})`) // id-list-ok: the openings of one measurement
    const { error: deleteOpeningsError } = await deleteOpenings
    if (deleteOpeningsError) throw deleteOpeningsError
  }

  // Explicit deletes only, and only walls of this report that the page did not just save.
  const toDelete = deletedIds.filter((id) => existingById.has(id) && !keptElevationIds.has(id))
  if (toDelete.length > 0) {
    const { error: deleteElevationsError } = await supabase
      .from('job_measure_elevations')
      .delete()
      .eq('org_id', context.orgId)
      .eq('report_id', report.id)
      .in('id', toDelete)
    if (deleteElevationsError) throw deleteElevationsError
  }

  return loadExteriorMeasure(supabase, context)
}

export async function uploadExteriorMeasurePhoto(args: {
  supabase: ReturnType<typeof createServiceClient>
  context: MeasureContext
  userId: string
  file: File
  elevationId?: string | null
  openingId?: string | null
  caption?: string | null
}) {
  const { supabase, context, userId, file } = args

  const { data: report, error: reportError } = await supabase
    .from('job_measure_reports')
    .select('id')
    .eq('org_id', context.orgId)
    .eq('opportunity_id', context.opportunityId)
    .maybeSingle()

  if (reportError) throw reportError
  if (!report) throw new Error('Save the measure report before adding photos.')

  let elevationId: string | null = null
  if (args.elevationId) {
    const { data: elevation } = await supabase
      .from('job_measure_elevations')
      .select('id')
      .eq('id', args.elevationId)
      .eq('org_id', context.orgId)
      .eq('report_id', report.id)
      .maybeSingle()
    if (!elevation) throw new Error('Elevation not found')
    elevationId = elevation.id
  }

  let openingId: string | null = null
  if (args.openingId) {
    const { data: opening } = await supabase
      .from('job_measure_openings')
      .select('id, elevation_id')
      .eq('id', args.openingId)
      .eq('org_id', context.orgId)
      .eq('report_id', report.id)
      .maybeSingle()
    if (!opening) throw new Error('Opening not found')
    openingId = opening.id
    elevationId = elevationId || opening.elevation_id
  }

  const photoId = crypto.randomUUID()
  const safeName = safeUploadFilename(file.name, 'measure-photo')
  const storagePath = `${context.orgId}/opportunities/${context.opportunityId}/measure/${photoId}_${safeName}`
  const fileBuffer = Buffer.from(await file.arrayBuffer())

  const { error: uploadError } = await supabase.storage.from(FILES_BUCKET).upload(storagePath, fileBuffer, {
    contentType: file.type || 'application/octet-stream',
    upsert: false,
  })
  if (uploadError) throw uploadError

  const { data: photo, error: insertError } = await supabase
    .from('job_measure_photos')
    .insert({
      id: photoId,
      org_id: context.orgId,
      report_id: report.id,
      elevation_id: elevationId,
      opening_id: openingId,
      opportunity_id: context.opportunityId,
      job_id: context.jobId,
      storage_path: storagePath,
      filename: safeName,
      file_size: file.size,
      mime_type: file.type || null,
      caption: args.caption || null,
      created_by: userId,
    })
    .select('*')
    .single()

  if (insertError) {
    await supabase.storage.from(FILES_BUCKET).remove([storagePath])
    throw insertError
  }

  const { data: signed } = await supabase.storage
    .from(FILES_BUCKET)
    .createSignedUrl(photo.storage_path, 60 * 60 * 24 * 7)

  return { ...photo, url: signed?.signedUrl ?? null }
}
