import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { dealInViewerScope } from '@/lib/deal-scope'
import { ensureDealLead, releaseDealLead } from '@/lib/deal-lead'
import { missingInspectionBasics } from '@/lib/deal-inspection-schedule'
import { userHasSchedulingCreate } from '@/lib/scheduling-create-permission'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Book the inspection for a DEAL. The ONE scheduler is the lead's (`POST /api/leads/[id]/schedule-inspection`, which owns the
 * permission, round-robin and calendar sync); this route only finds the deal's lead (making one for a deal that has none), forwards
 * the same body, and pins the booked appointment to THIS deal.
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { profile } = await requireAuthApi()
    if (!UUID.test(params.id)) return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
    const admin = createServiceClient()

    if (!(await userHasSchedulingCreate(admin, profile.id, profile))) {
      return NextResponse.json({ error: 'You do not have permission to schedule inspections. Ask an admin to grant “Create Appointments” (scheduling:create) for your role or user.', code: 'SCHEDULING_FORBIDDEN' }, { status: 403 })
    }

    const { data: deal } = await admin
      .from('opportunities')
      .select('id, status, lead_id, customer_id, owner_user_id, setter_user_id, address_text, inspection_outcome')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .maybeSingle()
    if (!deal) return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
    if (!(await dealInViewerScope(admin, { id: profile.id, org_id: profile.org_id, role: profile.role, is_super_admin: (profile as { is_super_admin?: boolean | null }).is_super_admin }, { id: deal.id, owner_user_id: deal.owner_user_id, setter_user_id: deal.setter_user_id, lead_id: deal.lead_id }))) {
      return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
    }
    if (deal.status === 'won' || deal.status === 'lost') return NextResponse.json({ error: 'This deal is closed.' }, { status: 409 })

    const body = await request.json().catch(() => ({}))
    if (typeof body?.inspection_scheduled_for !== 'string' || !body.inspection_scheduled_for.trim()) {
      return NextResponse.json({ error: 'inspection_scheduled_for is required' }, { status: 400 })
    }

    const { data: customer } = deal.customer_id
      ? await admin.from('customers').select('name, phone, email, address_text, category').eq('id', deal.customer_id).eq('org_id', profile.org_id).maybeSingle()
      : { data: null }

    if (!deal.lead_id) {
      const missing = missingInspectionBasics({ name: customer?.name, phone: customer?.phone, address: deal.address_text || customer?.address_text })
      if (missing.length > 0) return NextResponse.json({ error: `Save ${missing.join(', ')} before scheduling.` }, { status: 400 })
    }

    // A rep may only reach leads they own (the lead route enforces it), so a rep's own lead is theirs.
    // Never a deactivated user as the lead's owner.
    let ownerId = profile.id
    if (profile.role !== 'rep' && deal.setter_user_id) {
      const { data: setter } = await admin.from('users').select('id, active').eq('id', deal.setter_user_id).eq('org_id', profile.org_id).maybeSingle()
      if (setter && setter.active !== false) ownerId = setter.id as string
    }
    const lead = await ensureDealLead(admin, profile.org_id, ownerId, { id: deal.id, lead_id: deal.lead_id, customer_id: deal.customer_id, address_text: deal.address_text }, customer)
    if (!lead.ok) {
      if (lead.code === 'customer_has_lead') {
        return NextResponse.json({ error: 'This customer already has a lead. Book the inspection from that lead.', code: 'CUSTOMER_HAS_LEAD', lead_id: lead.leadId }, { status: 409 })
      }
      return NextResponse.json({ error: 'Could not prepare this deal for scheduling.' }, { status: 500 })
    }

    const host = request.headers.get('x-forwarded-host')
    const proto = request.headers.get('x-forwarded-proto')
    const origin = host && proto ? `${proto}://${host}` : request.nextUrl.origin
    const cookie = request.headers.get('cookie') ?? ''
    const res = await fetch(`${origin}/api/leads/${lead.leadId}/schedule-inspection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify({
        inspection_scheduled_for: body.inspection_scheduled_for,
        use_round_robin: body.use_round_robin,
        closer_user_id: body.closer_user_id,
      }),
    })
    const data = await res.json().catch(() => ({ error: 'Invalid response from scheduling service' }))

    if (!res.ok) {
      if (lead.created) await releaseDealLead(admin, profile.org_id, deal.id, lead.leadId)
      return NextResponse.json(data, { status: res.status })
    }

    // The lead scheduler pins the appointment to the lead's newest deal; this booking is for THIS deal.
    const appointmentId = typeof data?.appointment_id === 'string' ? data.appointment_id : null
    if (appointmentId) {
      await admin.from('scheduled_appointments').update({ opportunity_id: deal.id }).eq('id', appointmentId).eq('org_id', profile.org_id).eq('lead_id', lead.leadId)
    }
    return NextResponse.json({ ...data, opportunity_id: deal.id }, { status: res.status })
  } catch (e) {
    const msg = String((e as Error)?.message || 'Unauthorized')
    if (msg.includes('Unauthorized') || msg.includes('Account disabled')) return NextResponse.json({ error: msg }, { status: 401 })
    console.error('POST /api/opportunities/[id]/schedule-inspection', e)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}
