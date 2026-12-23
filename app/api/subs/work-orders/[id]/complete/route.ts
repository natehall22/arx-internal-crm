import { NextRequest, NextResponse } from 'next/server'
import { getMailTransport } from '@/lib/setter-email'
import { orgAppUrl } from '@/lib/company-links'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { isUserActiveForTransactionalEmail } from '@/lib/user-email-eligibility'
import { getCrmEmailFrom } from '@/lib/crm-email-from'
import { SERVICE_VISIT_TYPE } from '@/lib/service-plans'
import { checkAfterPhotoGate, jobIsOnLot, loadAfterPhotoRules } from '@/lib/after-photos-db'
import { jobChecklistLock } from '@/lib/job-checklist-db'
import { CREW_WORK_FINISHED_MESSAGE, crewAccessClosedNow } from '@/lib/crew-link'
import { orgDb } from '@/lib/supabase/org-db'
import { loadSubForUser } from '@/lib/sub-portal'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    const serviceClient = createServiceClient()

    // Who and which work order: read on the server (lib/sub-portal.ts), never through the sub's own token.
    const sub = await loadSubForUser(serviceClient, profile)
    if (!sub) {
      return NextResponse.json({ error: 'Not a sub contractor' }, { status: 403 })
    }
    const subId = sub.subId
    const subInfo = { company_name: sub.companyName, org_id: sub.orgId }

    // Verify work order is assigned to this sub
    const { data: woRow, error: woError } = await orgDb(serviceClient, sub.orgId)
      .from('work_orders')
      .select('id, status, title, description, address, city, state, job_id, work_order_type, org_id, assigned_user_id')
      .eq('id', params.id)
      .eq('assigned_sub_id', subId)
      // A service-plan visit is completed only through lib/service-plans-db (it starts the follow-on inspection).
      .neq('work_order_type', SERVICE_VISIT_TYPE)
      .maybeSingle()
    const workOrder = woRow as { id: string; status: string; title: string | null; description: string | null; address: string | null; city: string | null; state: string | null; job_id: string | null; work_order_type: string; org_id: string; assigned_user_id: string | null } | null

    if (woError || !workOrder) {
      return NextResponse.json({ error: 'Work order not found or not assigned to you' }, { status: 404 })
    }

    // Check if already completed
    if (workOrder.status === 'completed') {
      return NextResponse.json({ error: 'Work order is already completed' }, { status: 400 })
    }

    // The job itself is finished or cancelled: closed to the sub (2026-12-22, Nathan; lib/crew-link.ts crewAccessClosed).
    if (workOrder.status === 'cancelled') return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE }, { status: 410 })
    if (workOrder.job_id) {
      const { data: parent } = await orgDb(serviceClient, workOrder.org_id).from('production_jobs').select('status, completed_at, cancelled_at').eq('id', workOrder.job_id).maybeSingle()
      const pj = parent as { status: string | null; completed_at: string | null; cancelled_at: string | null } | null
      if (pj && (await crewAccessClosedNow(serviceClient, workOrder.org_id, { jobStatus: pj.status, jobCompletedAt: pj.completed_at, jobCancelledAt: pj.cancelled_at }))) {
        return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE }, { status: 410 })
      }
    }

    // "Required after photos" on lot stops: a work order on a builder's lot is not complete until its four tagged photos
    // (front, back, left, right) are in, taken through the crew photo link. OFF = unchanged. The office has the audited override.
    if (workOrder.job_id && workOrder.work_order_type === 'install' && (await loadAfterPhotoRules(serviceClient, workOrder.org_id)).lot && (await jobIsOnLot(serviceClient, workOrder.org_id, workOrder.job_id))) {
      const gate = await checkAfterPhotoGate(serviceClient, workOrder.org_id, workOrder.id, true)
      if (!gate.ok) return NextResponse.json({ error: gate.status === 409 ? `${gate.error} Take the front, back, left and right photos from your crew photo link (the link in your schedule email), then complete this.` : gate.error, missingPhotoTags: gate.missingPhotoTags }, { status: gate.status })
    }

    // The job's checklist (lib/job-checklist.ts): a sub can't complete while an item is open, like the crew phone (no override here;
    // the office has the audited "complete anyway").
    if (workOrder.job_id) {
      const lock = await jobChecklistLock(serviceClient, workOrder.org_id, workOrder.job_id)
      if (lock === 'unknown') return NextResponse.json({ error: 'Could not check the job’s checklist. Try again.' }, { status: 503 })
      if (lock) return NextResponse.json({ error: lock }, { status: 409 })
    }

    // Parse form data
    const formData = await request.formData()
    const completionNote = formData.get('completion_note') as string

    if (!completionNote?.trim()) {
      return NextResponse.json({ error: 'Completion note is required' }, { status: 400 })
    }

    // Collect photos
    const workDonePhotos: File[] = []
    const cleanupPhotos: File[] = []

    const entries = Array.from(formData.entries())
    for (let i = 0; i < entries.length; i++) {
      const [key, value] = entries[i]
      if (key.startsWith('work_done_photo_') && value instanceof File) {
        workDonePhotos.push(value)
      } else if (key.startsWith('cleanup_photo_') && value instanceof File) {
        cleanupPhotos.push(value)
      }
    }

    if (workDonePhotos.length === 0) {
      return NextResponse.json({ error: 'At least 1 work done photo required' }, { status: 400 })
    }

    if (cleanupPhotos.length === 0) {
      return NextResponse.json({ error: 'At least 1 cleanup photo required' }, { status: 400 })
    }

    // Upload photos to Supabase storage
    const uploadedPhotos: { path: string; type: 'work_done' | 'cleanup' }[] = []
    const timestamp = Date.now()

    for (let i = 0; i < workDonePhotos.length; i++) {
      const file = workDonePhotos[i]
      const ext = file.name.split('.').pop() || 'jpg'
      const path = `work-orders/${params.id}/work_done_${timestamp}_${i}.${ext}`
      
      const arrayBuffer = await file.arrayBuffer()
      const buffer = Buffer.from(arrayBuffer)

      // Try work-order-photos bucket first, then files bucket
      let uploadError = null
      let usedBucket = 'work-order-photos'

      const { error: err1 } = await serviceClient.storage
        .from('work-order-photos')
        .upload(path, buffer, { contentType: file.type })

      if (err1) {
        usedBucket = 'files'
        const { error: err2 } = await serviceClient.storage
          .from('files')
          .upload(path, buffer, { contentType: file.type })
        uploadError = err2
      }

      if (!uploadError) {
        uploadedPhotos.push({ path: `${usedBucket}/${path}`, type: 'work_done' })
      }
    }

    for (let i = 0; i < cleanupPhotos.length; i++) {
      const file = cleanupPhotos[i]
      const ext = file.name.split('.').pop() || 'jpg'
      const path = `work-orders/${params.id}/cleanup_${timestamp}_${i}.${ext}`
      
      const arrayBuffer = await file.arrayBuffer()
      const buffer = Buffer.from(arrayBuffer)

      let uploadError = null
      let usedBucket = 'work-order-photos'

      const { error: err1 } = await serviceClient.storage
        .from('work-order-photos')
        .upload(path, buffer, { contentType: file.type })

      if (err1) {
        usedBucket = 'files'
        const { error: err2 } = await serviceClient.storage
          .from('files')
          .upload(path, buffer, { contentType: file.type })
        uploadError = err2
      }

      if (!uploadError) {
        uploadedPhotos.push({ path: `${usedBucket}/${path}`, type: 'cleanup' })
      }
    }

    // Insert photo records
    for (const photo of uploadedPhotos) {
      await serviceClient
        .from('work_order_photos')
        .insert({
          org_id: workOrder.org_id,
          work_order_id: params.id,
          photo_type: photo.type,
          storage_path: photo.path,
          uploaded_by_sub_id: subId,
        })
    }

    // Update work order status
    const { error: updateError } = await serviceClient
      .from('work_orders')
      .update({
        status: 'completed',
        sub_completion_notes: completionNote,
        completed_by_sub_id: subId,
        completed_at: new Date().toISOString(),
      })
      .eq('id', params.id)
      .eq('org_id', workOrder.org_id)

    if (updateError) {
      console.error('Error updating work order:', updateError)
      return NextResponse.json({ error: 'Failed to update work order' }, { status: 500 })
    }

    // Get job address for notification
    let jobAddress = [workOrder.address, workOrder.city, workOrder.state].filter(Boolean).join(', ')
    
    if (workOrder.job_id) {
      const { data: job } = await serviceClient
        .from('production_jobs')
        .select('address_text')
        .eq('id', workOrder.job_id)
        .single()
      
      if (job?.address_text) {
        jobAddress = job.address_text
      }
    }

    // Find PM to notify (assigned_user_id on work order, or whoever created the job)
    let pmUserId = workOrder.assigned_user_id
    
    if (!pmUserId && workOrder.job_id) {
      const { data: job, error: jobError } = await serviceClient
        .from('production_jobs')
        .select('created_by')
        .eq('id', workOrder.job_id)
        .single()
      if (jobError) console.error('Work order complete: who to notify:', jobError)
      
      pmUserId = job?.created_by
    }

    // Create in-app notification for PM
    if (pmUserId) {
      const notificationTitle = `${subInfo.company_name} completed work order: ${workOrder.title}`
      const notificationBody = `Work order completed on ${jobAddress}`
      const linkUrl = workOrder.job_id ? `/ops/jobs/${workOrder.job_id}` : `/work-orders/${params.id}`

      await serviceClient
        .from('notifications')
        .insert({
          org_id: workOrder.org_id,
          recipient_user_id: pmUserId,
          type: 'work_order_completed',
          title: notificationTitle,
          body: notificationBody,
          link_url: linkUrl,
        })

      // Send email notification to PM
      const { data: pmUser } = await serviceClient
        .from('users')
        .select('email, full_name')
        .eq('id', pmUserId)
        .single()

      if (
        pmUser?.email &&
        (await isUserActiveForTransactionalEmail(serviceClient, pmUserId))
      ) {
        try {
          const transporter = getMailTransport(workOrder.org_id)

          const appUrl = await orgAppUrl(workOrder.org_id)

          await transporter.sendMail({
            from: await getCrmEmailFrom(workOrder.org_id),
            to: pmUser.email,
            subject: `✅ Work Order Completed — ${jobAddress}`,
            html: `
              <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                <h2 style="color: #16a34a;">Work Order Completed</h2>
                <p><strong>Sub:</strong> ${subInfo.company_name}</p>
                <p><strong>Work Order:</strong> ${workOrder.title}</p>
                <p><strong>Address:</strong> ${jobAddress}</p>
                <p><strong>Completion Note:</strong></p>
                <div style="background: #f3f4f6; padding: 12px; border-radius: 8px; margin: 12px 0;">
                  ${completionNote}
                </div>
                <p><strong>Photos Uploaded:</strong> ${uploadedPhotos.length} (${workDonePhotos.length} work done, ${cleanupPhotos.length} cleanup)</p>
                <p style="margin-top: 24px;">
                  <a href="${appUrl}${linkUrl}" style="display: inline-block; background: #4f46e5; color: white; padding: 12px 24px; text-decoration: none; border-radius: 8px;">
                    View Details
                  </a>
                </p>
              </div>
            `,
          })
        } catch (emailError) {
          console.error('Error sending PM notification email:', emailError)
        }
      }
    }

    return NextResponse.json({ 
      success: true,
      photos_uploaded: uploadedPhotos.length,
    })

  } catch (error) {
    console.error('Error completing work order:', error)
    return NextResponse.json({ error: 'Failed to complete work order' }, { status: 500 })
  }
}
