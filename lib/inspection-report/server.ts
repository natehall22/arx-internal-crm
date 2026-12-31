import { dealHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { User } from '@/lib/types/database'
import { getOrgBrand, getUserPhone, type OrgBrand } from '@/lib/org-brand'
import { formatDateLong } from '@/lib/format'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { normalizeReportDoc, REPORT_BUCKET, ReportDoc, ReportPhotoMeta, seedReportDoc } from './types'

type ReportProfile = Pick<User, 'id' | 'role' | 'org_id'> & { is_super_admin?: boolean | null; category_limit?: unknown }

/** Who may touch a report: whoever may open its deal (the shared gate: closers their own, work categories). */
export async function assertRepCanAccessReport(
  admin: SupabaseClient,
  profile: ReportProfile,
  report: Pick<ReportRow, 'opportunity_id'>
): Promise<{ ok: true } | { ok: false; status: 404 }> {
  return (await dealHiddenFrom(admin, profile, report.opportunity_id)) ? { ok: false, status: 404 } : { ok: true }
}

export function opportunityAccessResponse(
  result: { ok: false; status: 404 }
): NextResponse {
  return NextResponse.json({ error: 'Not found' }, { status: result.status })
}

/** requireAuthApi() throws — map its errors to 401 instead of a generic 500. */
export function authErrorResponse(err: unknown): NextResponse | null {
  if (err instanceof Error && (err.message === 'Unauthorized' || err.message === 'Account disabled')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return null
}

export const MAX_REPORT_PHOTOS = 300
export const PHOTO_SIGNED_URL_TTL = 60 * 60 * 24 // 24h — builder sessions are same-day

export interface ReportRow {
  id: string
  org_id: string
  opportunity_id: string
  created_by_user_id: string | null
  doc: unknown
  status: 'draft' | 'ready' | 'sent'
  share_token: string
  pdf_storage_path: string | null
  pdf_size_bytes: number | null
  pdf_photo_count: number | null
  pdf_generated_at: string | null
  last_sent_to: string | null
  last_sent_at: string | null
  created_at: string
  updated_at: string
  doc_updated_at: string | null
}

/**
 * Normalize a stored/posted report doc with its org's brand and its rep's phone (the report's creator,
 * `created_by_user_id`) — used only to fill fields the doc is missing; stored footers always win.
 */
export async function normalizeReportDocForOrg(
  admin: SupabaseClient,
  raw: unknown,
  report: { org_id: string; created_by_user_id?: string | null }
): Promise<{ doc: ReportDoc; brand: OrgBrand; repPhone: string | null }> {
  const [brand, repPhone] = await Promise.all([
    getOrgBrand(admin, report.org_id),
    getUserPhone(admin, report.created_by_user_id, report.org_id),
  ])
  return { doc: normalizeReportDoc(raw, { repPhone }, brand), brand, repPhone }
}

const REPORT_COLUMNS =
  'id, org_id, opportunity_id, created_by_user_id, doc, status, share_token, pdf_storage_path, pdf_size_bytes, pdf_photo_count, pdf_generated_at, last_sent_to, last_sent_at, created_at, updated_at, doc_updated_at'

export async function fetchReportForOrg(
  admin: SupabaseClient,
  reportId: string,
  orgId: string
): Promise<ReportRow | null> {
  const { data } = await admin
    .from('inspection_reports')
    .select(REPORT_COLUMNS)
    .eq('id', reportId)
    .eq('org_id', orgId)
    .maybeSingle()
  return (data as ReportRow | null) ?? null
}

export async function fetchReportPhotos(
  admin: SupabaseClient,
  reportId: string,
  orgId: string
): Promise<ReportPhotoMeta[]> {
  const { data } = await admin
    .from('inspection_report_photos')
    .select('id, storage_path, width, height, created_at')
    .eq('report_id', reportId)
    .eq('org_id', orgId)
    .order('created_at', { ascending: true })
  return (data as ReportPhotoMeta[] | null) ?? []
}

export async function attachSignedUrls(
  admin: SupabaseClient,
  photos: ReportPhotoMeta[]
): Promise<ReportPhotoMeta[]> {
  if (!photos.length) return photos
  const { data: signed } = await admin.storage
    .from(REPORT_BUCKET)
    .createSignedUrls(photos.map((p) => p.storage_path), PHOTO_SIGNED_URL_TTL)
  const byPath = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]))
  return photos.map((p) => ({ ...p, url: byPath.get(p.storage_path) ?? null }))
}

/**
 * Latest report for the opportunity, or a fresh draft seeded from CRM data.
 * One-tap desire path: the rep never fills in what the CRM already knows.
 */
export async function getOrCreateReport(
  admin: SupabaseClient,
  params: { opportunityId: string; profile: ReportProfile }
): Promise<{ report: ReportRow; created: boolean } | { error: string; status: number }> {
  const { opportunityId, profile } = params
  const orgId = profile.org_id
  const userId = profile.id

  const { data: opp } = await admin
    .from('opportunities')
    .select('id, org_id, address_text, customer_id, lead_id')
    .eq('id', opportunityId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!opp) return { error: 'Opportunity not found', status: 404 }
  if (await dealHiddenFrom(admin, profile, opportunityId)) return { error: 'Opportunity not found', status: 404 }

  const { data: existing } = await admin
    .from('inspection_reports')
    .select(REPORT_COLUMNS)
    .eq('opportunity_id', opportunityId)
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (existing) return { report: existing as ReportRow, created: false }

  // Prefill owner name (customer, else lead homeowner) + rep name
  let ownerName = ''
  if (opp.customer_id) {
    const { data: cust } = await admin
      .from('customers')
      .select('name')
      .eq('id', opp.customer_id)
      .maybeSingle()
    ownerName = cust?.name || ''
  }
  if (!ownerName && opp.lead_id) {
    const { data: lead } = await admin
      .from('leads')
      .select('homeowner_name')
      .eq('id', opp.lead_id)
      .maybeSingle()
    ownerName = lead?.homeowner_name || ''
  }
  const { data: me } = await admin.from('users').select('full_name, phone').eq('id', userId).eq('org_id', orgId).maybeSingle()

  const [brand, today] = await Promise.all([getOrgBrand(admin, orgId), orgTodayYmd(admin, orgId)])
  const doc = seedReportDoc(
    {
      ownerName,
      address: opp.address_text || '',
      preparedBy: me?.full_name ? `${me.full_name}, ${brand.name}` : brand.name,
      // the report's rep (its creator, = created_by_user_id) — customers call the rep, else the company
      repPhone: me?.phone,
      reportDate: formatDateLong(today),
    },
    brand
  )

  const { data: createdRow, error } = await admin
    .from('inspection_reports')
    .insert({
      org_id: orgId,
      opportunity_id: opportunityId,
      created_by_user_id: userId,
      doc,
    })
    .select(REPORT_COLUMNS)
    .single()
  if (error) {
    // Unique index on opportunity_id: another device won the create race — use theirs.
    if (error.code === '23505') {
      const { data: raced } = await admin
        .from('inspection_reports')
        .select(REPORT_COLUMNS)
        .eq('opportunity_id', opportunityId)
        .eq('org_id', orgId)
        .maybeSingle()
      if (raced) return { report: raced as ReportRow, created: false }
    }
    return { error: 'Failed to create report', status: 500 }
  }
  if (!createdRow) return { error: 'Failed to create report', status: 500 }
  return { report: createdRow as ReportRow, created: true }
}
