import { dealHiddenFrom } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { insuranceFieldsSetInPatch } from '@/lib/org-features'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { saveDealSaleCredit, SALE_CREDIT_EDIT_ROLES, type SaleCreditChange } from '@/lib/deal-sale-credit'
import { isSuperAdmin } from '@/lib/super-admin'
import { canSetReferredBy, getPartnerAccess } from '@/lib/referral-partners'
import { createServiceClient } from '@/lib/supabase/service'
import { orgDb } from '@/lib/supabase/org-db'
import { isContactScoped, myLeadIds } from '@/lib/contact-scope'
import { dealInViewerScope } from '@/lib/deal-scope'
import { dealOwnPin, findDealPin } from '@/lib/deal-own-pin'
import { propertyAddressKey } from '@/lib/service-plans'
import { canDeleteDeal, deleteDealGuarded, dealDeleteBlock, loadDealDeleteFacts } from '@/lib/deal-delete-guard'

export const dynamic = 'force-dynamic'

// Plain reps (rep/sales_rep/closer) may only reach an opportunity they own, set, or are the
// assigned closer on via the linked lead — same three checks the list endpoint
// (app/api/opportunities/route.ts GET) uses to scope org-wide browsing. Everyone else
// (managers, admins, and any other role) is unrestricted here, matching that same list
// endpoint's `isRep` gate: only rep/sales_rep/closer get narrowed, nobody else does today.
async function canRepAccessOpportunity(
  adminClient: ReturnType<typeof createServiceClient>,
  profile: { role: string; org_id: string; custom_role_id?: string | null; is_super_admin?: boolean | null },
  userId: string,
  opportunity: { id: string; owner_user_id: string | null; setter_user_id: string | null; lead_id: string | null }
): Promise<boolean> {
  // Setters / canvassers: deals they are on, or on a lead of theirs (lib/contact-scope.ts — same rule as the database).
  if (await isContactScoped(adminClient, { id: userId, role: profile.role, custom_role_id: profile.custom_role_id ?? null, is_super_admin: profile.is_super_admin ?? null })) {
    if ([opportunity.owner_user_id, opportunity.setter_user_id, (opportunity as { assigned_user_id?: string | null }).assigned_user_id].includes(userId)) return true
    return !!opportunity.lead_id && (await myLeadIds(adminClient, userId, [opportunity.lead_id])).has(opportunity.lead_id)
  }
  // Everyone else: the ONE deal scope the lists use (lib/deal-scope.ts — reps their deals, managers their team, the rest all).
  return dealInViewerScope(adminClient, { id: userId, org_id: profile.org_id, role: profile.role, is_super_admin: profile.is_super_admin }, opportunity)
}

// GET - Get a single opportunity
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    let authContext: Awaited<ReturnType<typeof requireAuthApi>>
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (await dealHiddenFrom(createServiceClient(), authContext.profile, params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const profile = authContext.profile
    const adminClient = createServiceClient()
    const { data: opportunity, error } = await adminClient
      .from('opportunities')
      .select('*')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (error || !opportunity) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    // Reps only get records they own, set, or are the assigned closer on via the lead —
    // mirrors the list endpoint's scoping (app/api/opportunities/route.ts GET) so this
    // by-id lookup can't be used to bypass the list's ownership filter. Managers/admins
    // (anyone outside this role set) are unrestricted, same as the list endpoint.
    if (!(await canRepAccessOpportunity(adminClient, profile, authContext.authUser.id, opportunity))) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    return NextResponse.json({ opportunity })
  } catch (error) {
    console.error('Opportunity GET error:', error)
    return NextResponse.json({
      error: error instanceof Error ? error.message : 'Failed to fetch opportunity'
    }, { status: 500 })
  }
}

// PATCH - Update an opportunity
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    let authContext: Awaited<ReturnType<typeof requireAuthApi>>
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (await dealHiddenFrom(createServiceClient(), authContext.profile, params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const profile = authContext.profile
    const adminClient = createServiceClient()
    const body = await request.json()


    // Whitelist updateable fields to prevent mass-assignment of org_id, id, etc.
    const ALLOWED_FIELDS = new Set([
      'status', 'stage', 'outcome', 'notes', 'inspection_outcome', 'inspection_outcome_at',
      'inspection_notes', 'sale_amount', 'contact_name', 'contact_email', 'contact_phone',
      'address_text', 'assigned_user_id', 'closer_user_id', 'setter_user_id', 'owner_user_id',
      'job_source', 'insurance_stage', 'referral_partner_id',
      'insurance_company', 'claim_number', 'adjuster_name', 'adjuster_phone',
      'deductible', 'rcv', 'acv', 'profit_margin', 'contract_signed_at',
      'customer_id', 'follow_up_at', 'source', 'pipeline_stage',
    ])
    const updateData: Record<string, unknown> = {}
    for (const key of Object.keys(body)) {
      if (ALLOWED_FIELDS.has(key)) updateData[key] = body[key]
    }
    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })
    }
    // Insurance switched off for the company (Settings → Features): no new claim data (clearing is still fine).
    if (insuranceFieldsSetInPatch(updateData).length > 0) {
      const featureOff = await orgFeatureOffResponse(profile.org_id, 'insurance')
      if (featureOff) return featureOff
    }

    const touchesPayrollAttribution =
      Object.prototype.hasOwnProperty.call(updateData, 'setter_user_id') ||
      Object.prototype.hasOwnProperty.call(updateData, 'owner_user_id')

    if (
      touchesPayrollAttribution &&
      !SALE_CREDIT_EDIT_ROLES.has(String(profile.role || '').toLowerCase()) &&
      !isSuperAdmin(profile)
    ) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { data: existingOpp, error: existingErr } = await adminClient
      .from('opportunities')
      .select('id, setter_user_id, owner_user_id, lead_id, address_text, lat, lng')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (existingErr || !existingOpp) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    // Same ownership scoping as GET: a rep can't patch an opportunity they don't own/set/close,
    // even if they somehow have the id (e.g. from a stale link or another surface).
    if (!(await canRepAccessOpportunity(adminClient, profile, authContext.authUser.id, existingOpp))) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    // Setter / closer go through the one sale-credit writer: it locks them once the contract is
    // signed (owner + reason only, logged) and keeps the job's salesperson in step.
    if (touchesPayrollAttribution) {
      const next: SaleCreditChange = {}
      if (Object.prototype.hasOwnProperty.call(updateData, 'setter_user_id')) {
        next.setterUserId = (updateData.setter_user_id as string | null) || null
      }
      if (Object.prototype.hasOwnProperty.call(updateData, 'owner_user_id')) {
        next.closerUserId = (updateData.owner_user_id as string | null) || null
      }
      delete updateData.setter_user_id
      delete updateData.owner_user_id
      const saved = await saveDealSaleCredit(adminClient, {
        orgId: profile.org_id,
        opportunityId: params.id,
        actor: profile,
        next,
        reason: typeof body.sale_credit_change_reason === 'string' ? body.sale_credit_change_reason : null,
      })
      if (!saved.ok) {
        return NextResponse.json({ error: saved.error }, { status: saved.status })
      }
      if (Object.keys(updateData).length === 0) {
        const { data: refreshed } = await adminClient
          .from('opportunities')
          .select()
          .eq('id', params.id)
          .eq('org_id', profile.org_id)
          .single()
        return NextResponse.json({ opportunity: refreshed })
      }
    }

    // "Referred By": admin/owner/operations only; must be a partner in this org.
    let referredPartnerChanged = false
    if (Object.prototype.hasOwnProperty.call(updateData, 'referral_partner_id')) {
      // Referred By decides who is paid on the deal, so it carries the same gate as setter/closer.
      const partnerAccess = await getPartnerAccess(adminClient, authContext.authUser.id, profile)
      if (!canSetReferredBy(profile.role, partnerAccess)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      const nextPartnerId = updateData.referral_partner_id
      if (nextPartnerId !== null && typeof nextPartnerId !== 'string') {
        return NextResponse.json({ error: 'Invalid partner' }, { status: 400 })
      }
      if (nextPartnerId) {
        const { data: partnerRow } = await adminClient
          .from('referral_partners')
          .select('id')
          .eq('id', nextPartnerId)
          .eq('org_id', profile.org_id)
          .maybeSingle()
        if (!partnerRow) return NextResponse.json({ error: 'Partner not found' }, { status: 400 })
      }
      const { data: currentPartner } = await adminClient
        .from('opportunities')
        .select('referral_partner_id')
        .eq('id', params.id)
        .eq('org_id', profile.org_id)
        .single()
      referredPartnerChanged = (currentPartner?.referral_partner_id ?? null) !== (nextPartnerId ?? null)
    }

    // The pin follows the address: a new address (or a pin that is really the lead's house) is looked up again, else cleared.
    if (Object.prototype.hasOwnProperty.call(updateData, 'address_text')) {
      const address = typeof updateData.address_text === 'string' ? updateData.address_text : null
      const { data: lead } = existingOpp.lead_id
        ? await adminClient.from('leads').select('address_text, lat, lng').eq('id', existingOpp.lead_id).eq('org_id', profile.org_id).maybeSingle()
        : { data: null }
      const moved = propertyAddressKey(address) !== propertyAddressKey(existingOpp.address_text)
      const borrowed = existingOpp.lat != null && !dealOwnPin({ ...existingOpp, address_text: address }, lead)
      if (moved || borrowed) {
        const pin = await findDealPin(address, lead)
        updateData.lat = pin?.lat ?? null
        updateData.lng = pin?.lng ?? null
      }
    }

    const { data: opportunity, error } = await adminClient
      .from('opportunities')
      .update(updateData)
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .select()
      .single()

    if (error) {
      console.error('Opportunity update error:', error)
      return NextResponse.json({ error: 'Failed to update opportunity' }, { status: 500 })
    }

    // Referred By changed after the job already exists: re-record the partner owner as of the sale.
    if (referredPartnerChanged) {
      const { data: jobsForOpp } = await adminClient
        .from('production_jobs')
        .select('id, project:projects!inner(opportunity_id)')
        .eq('org_id', profile.org_id)
        .eq('project.opportunity_id', params.id)
      for (const job of jobsForOpp ?? []) {
        const { error: roleErr } = await adminClient.rpc('write_partner_owner_role', { p_job_id: job.id })
        if (roleErr) console.error('write_partner_owner_role failed:', roleErr)
      }
    }

    return NextResponse.json({ opportunity })
  } catch (error) {
    console.error('Opportunity PATCH error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to update opportunity' 
    }, { status: 500 })
  }
}

// DELETE - Delete an opportunity (admin only)
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    let authContext: Awaited<ReturnType<typeof requireAuthApi>>
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (await dealHiddenFrom(createServiceClient(), authContext.profile, params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const profile = authContext.profile
    const adminClient = createServiceClient()

    // Only admins / owners can delete opportunities (the same people the Delete button is shown to).
    if (!canDeleteDeal(profile)) {
      return NextResponse.json({ error: 'Only admins can delete opportunities' }, { status: 403 })
    }

    // Preferred: one database transaction that locks the deal, re-checks and deletes (no gap for a sale to slip into).
    try {
      const res = await deleteDealGuarded(adminClient, profile.org_id, params.id)
      if (res.outcome === 'deleted') return NextResponse.json({ success: true })
      if (res.outcome === 'not_found') return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
      if (res.outcome === 'blocked') return NextResponse.json({ error: res.message }, { status: 409 })
    } catch (e) {
      console.error('Opportunity delete failed', e)
      return NextResponse.json({ error: 'Failed to delete opportunity' }, { status: 500 })
    }

    // Fallback (database update not applied yet): check first, then delete company-scoped.
    // A deal that became a sale (won, contract, job, payments, invoices, approved quote) is never deleted: its records stay.
    try {
      const facts = await loadDealDeleteFacts(adminClient, profile.org_id, params.id)
      if (!facts) return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
      const block = dealDeleteBlock(facts)
      if (block) return NextResponse.json({ error: block }, { status: 409 })
    } catch (e) {
      console.error('Opportunity delete guard failed', e)
      return NextResponse.json({ error: 'Could not check whether this deal has sales records, so it was not deleted.' }, { status: 500 })
    }

    // First, check if the opportunity exists and belongs to the org
    const { data: opportunity, error: fetchError } = await adminClient
      .from('opportunities')
      .select('id, lead_id')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (fetchError || !opportunity) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    // Delete related records first, each company-scoped (the guard above already refused a deal with a job, contract or money).
    const db = orgDb(adminClient, profile.org_id)
    for (const table of ['proposals', 'projects', 'activities', 'scheduled_appointments', 'roof_measurements']) {
      const { error: childError } = await db.from(table).delete().eq('opportunity_id', params.id)
      if (childError) {
        console.error(`Opportunity delete: ${table}`, childError)
        return NextResponse.json({ error: 'Failed to delete opportunity' }, { status: 500 })
      }
    }

    // Now delete the opportunity
    const { error: deleteError } = await adminClient
      .from('opportunities')
      .delete()
      .eq('id', params.id)
      .eq('org_id', profile.org_id)

    if (deleteError) {
      console.error('Opportunity delete error:', deleteError)
      return NextResponse.json({ error: 'Failed to delete opportunity' }, { status: 500 })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Opportunity DELETE error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to delete opportunity' 
    }, { status: 500 })
  }
}
