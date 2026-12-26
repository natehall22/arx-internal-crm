import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { firstForeignRef } from '@/lib/supabase/org-db'
import { isBarredFromProjectsUi, isOrgSuperuserRoleSlug } from '@/lib/permissions'
import { soldDealIds } from '@/lib/lead-credit-sync'
import { projectHiddenFrom } from '@/lib/category-scope'

// DELETE - Delete a project
export async function DELETE(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Only admins can delete projects
    if (profile.role !== 'admin') {
      return NextResponse.json({ error: 'Only admins can delete projects' }, { status: 403 })
    }

    // Verify project exists and belongs to user's org
    const { data: existingProject, error: fetchError } = await adminClient
      .from('projects')
      .select('id, org_id, address_text')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (fetchError || !existingProject) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }

    // Check if there's an associated production job
    const { data: associatedJob } = await adminClient
      .from('production_jobs')
      .select('id, job_number')
      .eq('project_id', params.id)
      .single()

    if (associatedJob) {
      return NextResponse.json({ 
        error: `Cannot delete project - it has an associated production job (${associatedJob.job_number}). Delete the job first.` 
      }, { status: 400 })
    }

    // Delete associated records first (files, activities, etc.)
    await adminClient.from('files').delete().eq('project_id', params.id)
    await adminClient.from('activities').delete().eq('project_id', params.id)

    // Delete the project
    const { error: deleteError } = await adminClient
      .from('projects')
      .delete()
      .eq('id', params.id)
      .eq('org_id', profile.org_id)

    if (deleteError) {
      console.error('Error deleting project:', deleteError)
      return NextResponse.json({ error: 'Failed to delete project' }, { status: 500 })
    }

    return NextResponse.json({ success: true, message: 'Project deleted successfully' })

  } catch (error) {
    console.error('Error in DELETE /api/projects/[id]:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH - Update a project
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Same people the project page lets edit it (it shows the edit controls to superusers, operations and regional managers);
    // this route had no role check at all, so any signed-in person could change any project by id.
    if (isBarredFromProjectsUi(profile.role) || !(isOrgSuperuserRoleSlug(profile.role) || ['operations', 'regional_manager'].includes(String(profile.role)))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (await projectHiddenFrom(adminClient, profile, params.id)) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }

    const body = await request.json()

    // Whitelist updateable fields to prevent mass-assignment
    const ALLOWED_FIELDS = new Set([
      'status', 'title', 'notes', 'address_text', 'owner_user_id', 'customer_id',
      'start_date', 'end_date', 'estimated_value', 'actual_value',
      'roof_type', 'square_footage', 'stories', 'slope', 'color', 'material',
      'insurance_claim_number', 'insurance_company', 'adjuster_name', 'adjuster_phone',
      'deductible', 'rcv', 'acv', 'pipeline_stage',
    ])
    const updateData: Record<string, unknown> = {}
    for (const key of Object.keys(body)) {
      if (ALLOWED_FIELDS.has(key)) updateData[key] = body[key]
    }
    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })
    }
    const foreign = await firstForeignRef(adminClient, profile.org_id, {
      owner_user_id: ['users', updateData.owner_user_id],
      customer_id: ['customers', updateData.customer_id],
    })
    if (foreign) {
      return NextResponse.json({ error: `${foreign === 'customer_id' ? 'Customer' : 'Owner'} not found` }, { status: 400 })
    }

    // The owner of a sold project is who the sale is credited to: changed on the deal (lib/deal-sale-credit.ts), never here.
    if ('owner_user_id' in updateData) {
      const { data: current, error: currentError } = await adminClient.from('projects').select('opportunity_id, owner_user_id').eq('id', params.id).eq('org_id', profile.org_id).maybeSingle()
      if (currentError) return NextResponse.json({ error: 'Could not check this project. Please try again.' }, { status: 503 })
      const deal = current?.opportunity_id as string | null | undefined
      if (deal && (current?.owner_user_id ?? null) !== (updateData.owner_user_id ?? null) && (await soldDealIds(adminClient, profile.org_id, [deal])).has(deal)) {
        return NextResponse.json({ error: 'This project is sold. Change who gets credit on its deal.' }, { status: 409 })
      }
    }

    // Update the project
    const { data: updatedProject, error: updateError } = await adminClient
      .from('projects')
      .update(updateData)
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .select()
      .single()

    if (updateError) {
      console.error('Error updating project:', updateError)
      return NextResponse.json({ error: 'Failed to update project' }, { status: 500 })
    }

    return NextResponse.json({ success: true, project: updatedProject })

  } catch (error) {
    console.error('Error in PATCH /api/projects/[id]:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
