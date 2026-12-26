import { dealHiddenFrom } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'
import { storageSafeFileName } from '@/lib/files/files-object'
import { requireAuthApi } from '@/lib/auth'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'
import { recordUploadedContract } from '@/lib/contracts/uploaded-contract'

export const dynamic = 'force-dynamic'

// POST - Upload signed contract: it counts like one signed here (lib/contracts/uploaded-contract.ts makes the sale and the job).
// No file = finish an upload whose job was not made.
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
    const picked = formData.get('signed_contract') as File | null
    const file = picked && picked.size > 0 ? picked : null
    if (file && !/\.(pdf|docx?|png|jpe?g)$/i.test(file.name)) {
      return NextResponse.json({ error: 'Upload a PDF, Word file or photo of the signed contract' }, { status: 400 })
    }

    // Verify opportunity exists and user has access
    let opportunityQuery = adminClient
      .from('opportunities')
      .select('id')
      .eq('id', opportunityId)
      .eq('org_id', profile.org_id)

    if (profile.role === 'rep') {
      opportunityQuery = opportunityQuery.eq('owner_user_id', profile.id)
    }

    const { data: opportunity, error: oppError } = await opportunityQuery.single()
    
    if (oppError || !opportunity) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    let storedPath: string | null = null
    const result = await recordUploadedContract(adminClient, profile.org_id, profile, {
      opportunityId,
      price: formData.get('contract_price'),
      storeFile: file && (async () => {
        const path = `org/${profile.org_id}/opportunities/${opportunityId}/contracts/${Date.now()}_${storageSafeFileName(file.name)}`
        const { error } = await adminClient.storage.from('files').upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type, upsert: false })
        if (error) {
          console.error('Contract upload error:', error)
          return null
        }
        storedPath = path
        return path
      }),
    })

    // The file is listed on the deal whenever it was stored, also when a later step has to be tried again.
    if (file && storedPath) {
      const projectId = result.ok ? result.projectId : null
      // Read now: the sale may have just made the customer.
      const { data: deal } = await adminClient.from('opportunities').select('customer_id').eq('id', opportunityId).eq('org_id', profile.org_id).maybeSingle()
      await adminClient.from('files').insert({
        org_id: profile.org_id,
        opportunity_id: opportunityId,
        project_id: projectId,
        customer_id: deal?.customer_id ?? null,
        user_id: profile.id,
        storage_path: storedPath,
        file_name: file.name,
        mime_type: file.type,
        tag: 'contract',
      })
      await adminClient.from('activities').insert({
        org_id: profile.org_id,
        opportunity_id: opportunityId,
        user_id: profile.id,
        type: 'status_change',
        body: result.ok ? (result.filed ? 'Signed contract uploaded.' : 'Signed contract uploaded. Job created.') : 'Signed contract uploaded. The job was not created yet.',
      })
    }

    if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status })
    return NextResponse.json({ success: true, projectId: result.projectId, jobId: result.jobId, jobNumber: result.jobNumber, message: result.filed ? 'Contract saved. This deal already has a job.' : 'Contract uploaded. Job created.' })
  } catch (error) {
    console.error('Contract upload API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to upload contract' 
    }, { status: 500 })
  }
}
