import { dealHiddenFrom } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'
import { storageSafeFileName } from '@/lib/files/files-object'
import { requireAuthApi } from '@/lib/auth'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'
import { soldDealPin } from '@/lib/deal-own-pin'

export const dynamic = 'force-dynamic'

// POST - Upload signed contract
export async function POST(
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

    const adminClient = createServiceClient()
    const profile = authContext.profile

    if (await resolveSalesDocAccessBarred(adminClient, authContext.authUser.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const opportunityId = params.id

    // Get the form data
    const formData = await request.formData()
    const file = formData.get('signed_contract') as File | null
    
    if (!file || file.size === 0) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 })
    }

    // Verify opportunity exists and user has access
    let opportunityQuery = adminClient
      .from('opportunities')
      .select('*, leads(*)')
      .eq('id', opportunityId)
      .eq('org_id', profile.org_id)

    if (profile.role === 'rep') {
      opportunityQuery = opportunityQuery.eq('owner_user_id', profile.id)
    }

    const { data: opportunity, error: oppError } = await opportunityQuery.single()
    
    if (oppError || !opportunity) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    // Check for existing project
    const { data: existingProject } = opportunity.lead_id
      ? await adminClient
          .from('projects')
          .select('id')
          .eq('lead_id', opportunity.lead_id)
          .maybeSingle()
      : { data: null }

    // Create or get customer
    let customerId = opportunity.customer_id
    if (!customerId) {
      const lead = opportunity.leads
      const { data: customer } = await adminClient
        .from('customers')
        .insert({
          org_id: profile.org_id,
          name: lead?.homeowner_name ?? null,
          phone: lead?.phone ?? null,
          email: lead?.email ?? null,
          address_text: lead?.address_text ?? null,
        })
        .select('*')
        .single()

      customerId = customer?.id ?? null
    }

    // Create project if needed
    let projectId = existingProject?.id ?? null
    if (!projectId) {
      const pin = await soldDealPin(opportunity, opportunity.leads)
      const { data: createdProject } = await adminClient
        .from('projects')
        .insert({
          org_id: profile.org_id,
          customer_id: customerId,
          lead_id: opportunity.lead_id,
          opportunity_id: opportunityId,
          owner_user_id: opportunity.owner_user_id,
          status: 'open',
          project_type: opportunity.project_type,
          address_text: opportunity.address_text,
          lat: pin?.lat ?? null,
          lng: pin?.lng ?? null,
          roof_squares: opportunity.roof_squares,
          siding_squares: opportunity.siding_squares,
          vents_count: opportunity.vents_count,
          layers: opportunity.layers,
          total_windows: opportunity.total_windows,
          windows_by_type: opportunity.windows_by_type,
          notes: opportunity.notes,
        })
        .select('id')
        .single()

      projectId = createdProject?.id ?? null
    } else {
      await adminClient
        .from('projects')
        .update({ opportunity_id: opportunityId, customer_id: customerId })
        .eq('id', projectId)
        .eq('org_id', profile.org_id)
        .is('opportunity_id', null)
    }

    // Upload file to storage
    const fileBuffer = Buffer.from(await file.arrayBuffer())
    const storagePath = `org/${profile.org_id}/opportunities/${opportunityId}/contracts/${Date.now()}_${storageSafeFileName(file.name)}`

    const { error: uploadError } = await adminClient.storage
      .from('files')
      .upload(storagePath, fileBuffer, {
        contentType: file.type,
        upsert: false,
      })

    if (uploadError) {
      console.error('Contract upload error:', uploadError)
      return NextResponse.json({ error: 'Failed to upload file' }, { status: 500 })
    }

    // Create file record
    await adminClient.from('files').insert({
      org_id: profile.org_id,
      opportunity_id: opportunityId,
      project_id: projectId,
      customer_id: customerId,
      user_id: profile.id,
      storage_path: storagePath,
      file_name: file.name,
      mime_type: file.type,
      tag: 'contract',
    })

    // Only mark won when a project exists (create may have failed silently before).
    if (projectId) {
      await adminClient
        .from('opportunities')
        .update({
          status: 'won',
          customer_id: customerId,
        })
        .eq('id', opportunityId)
        .eq('org_id', profile.org_id)

      // Update lead status if exists
      if (opportunity.lead_id) {
        await adminClient
          .from('leads')
          .update({ status: 'won' })
          .eq('id', opportunity.lead_id)
          .eq('org_id', profile.org_id)
      }
    } else {
      console.error(
        '[Opportunity Contract] No project id after create/lookup; opportunity not marked won. opportunityId=',
        opportunityId
      )
    }

    // Create activity records
    await adminClient.from('activities').insert({
      org_id: profile.org_id,
      opportunity_id: opportunityId,
      user_id: profile.id,
      type: 'status_change',
      body: projectId
        ? 'Signed contract uploaded. Project created.'
        : 'Signed contract uploaded; project was not created — check server logs.',
    })

    if (projectId) {
      await adminClient.from('activities').insert({
        org_id: profile.org_id,
        project_id: projectId,
        user_id: profile.id,
        type: 'status_change',
        body: 'Project created from signed contract.',
      })
    }

    return NextResponse.json({
      success: true,
      projectId,
      message: projectId
        ? 'Contract uploaded successfully. Project created.'
        : 'Contract uploaded but project could not be created. Opportunity was not marked won.',
    })
  } catch (error) {
    console.error('Contract upload API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to upload contract' 
    }, { status: 500 })
  }
}
