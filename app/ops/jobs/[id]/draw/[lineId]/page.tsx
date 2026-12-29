import { notFound, redirect } from 'next/navigation'

import DrawRequestView from '@/components/funding/DrawRequest'
import { requireAuth } from '@/lib/auth'
import { formatPhone } from '@/lib/format'
import { loadDrawRequest } from '@/lib/funding/draw-request-db'
import { fundingAccess } from '@/lib/funding/plan-db'
import { brandDocument, getOrgBrandResult } from '@/lib/org-brand'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uuid'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Draw request' }

/** One draw request to print for the bank. Same gate as the funding plan: billing people of this company, never a field role. */
export default async function DrawRequestPage({ params }: { params: { id: string; lineId: string } }) {
  const { profile } = await requireAuth()
  if (!isUuid(params.id) || !isUuid(params.lineId)) notFound()
  const admin = createServiceClient()
  const access = await fundingAccess(admin, profile, params.id)
  if (!access.ok) {
    if (access.status === 403) redirect('/dashboard')
    if (access.status === 404) notFound()
    throw new Error(access.error)
  }
  const [draw, org, today] = await Promise.all([loadDrawRequest(access.ctx, params.lineId), getOrgBrandResult(admin, profile.org_id), orgTodayYmd(admin, profile.org_id)])
  if (!draw) notFound()
  const brand = brandDocument(org.brand)
  return <DrawRequestView draw={draw} jobId={params.id} today={today} company={{ name: brand.name, address: brand.addressLine, phone: brand.phone ? formatPhone(brand.phone) : '', email: brand.email, read: org.ok }} />
}
