import { dealHiddenFrom, limitCol } from '@/lib/category-scope'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { mapScheduledAppointmentWriteError } from '@/lib/scheduled-appointment-errors'
import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { fromZonedTime } from 'date-fns-tz'
import { orgTimeZone } from '@/lib/timezone'
import { holdInsideSales, saveCloseAnswer } from '@/lib/close-visit'
import { derivedUuid } from '@/lib/derived-uuid'
import { soldDealIds, visitCreditForDeal } from '@/lib/lead-credit-sync'
import { appointmentStatusForOutcome, normalizeInspectionOutcomeId } from '@/lib/inspection-outcomes'
import { materializeSaleFromInspectionOutcome } from '@/lib/opportunity-sale-pipeline'
import {
  closeOutcomeNeedsVisit,
  dealStatusAfterCloseAnswer,
  getCloseOutcomeAction,
  getCloseOutcomeInsideSalesHandoff,
  getValidCloseOutcomeIdsFromSettings,
  resolveCloseOutcomeLabel,
  type CloseOutcomeConfigRow,
} from '@/lib/close-outcomes'
import {
  HANDOFF_INSIDE_SALES_PIPELINE_PREFIX,
  KNOCKBACK_PIPELINE_PREFIX,
  REP_WORKING_HANDOFF_PIPELINE_PREFIX,
} from '@/lib/inside-sales-follow-up'
import { sendSetterEmail } from '@/lib/setter-email'
import { computeInspectionFeedbackPromptAt } from '@/lib/scheduling-prompt'
import {
  fetchOrgAppointmentTypesFromTable,
  getCloseSlotBufferAfterFromTable,
  getCloseSlotDurationFromTable,
} from '@/lib/org-appointment-types'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

function getSessionFromRequest(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] || ''
  const cookieName = `sb-${projectRef}-auth-token`

  const singleCookie = req.cookies.get(cookieName)
  if (singleCookie?.value) {
    try {
      const decoded = decodeURIComponent(singleCookie.value)
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }

  const chunks: string[] = []
  let i = 0
  while (true) {
    const chunk = req.cookies.get(`${cookieName}.${i}`)
    if (!chunk?.value) break
    chunks.push(chunk.value)
    i++
  }

  if (chunks.length > 0) {
    try {
      const decoded = decodeURIComponent(chunks.join(''))
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }

  return null
}

export async function POST(request: NextRequest) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
    const sessionData = getSessionFromRequest(request)

    if (!sessionData?.access_token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }


    const activeSession = await getActiveSessionUser(sessionData.access_token)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const {
      data: { user },
      error: userError,
    } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const admin = createServiceClient()

    const { data: profile, error: profileError } = await admin
      .from('users')
      .select(`id, org_id, role, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (profileError || !profile?.org_id) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    const body = await request.json()
    const opportunityId = body.opportunity_id as string
    const closeAppointmentId = body.close_appointment_id as string | undefined
    const scheduledAppointmentId = body.scheduled_appointment_id as string | undefined
    const outcome = body.outcome as string
    const notes = (body.notes as string | undefined)?.trim() || null
    const follow_up_date = body.follow_up_date as string | undefined

    if (!opportunityId || !outcome) {
      return NextResponse.json({ error: 'opportunity_id and outcome are required' }, { status: 400 })
    }

    const { data: orgForOutcomes } = await admin
      .from('orgs')
      .select('settings, timezone')
      .eq('id', profile.org_id)
      .single()

    const closeOutcomeRows = orgForOutcomes?.settings?.close_outcomes as CloseOutcomeConfigRow[] | undefined
    const validCloseIds = getValidCloseOutcomeIdsFromSettings(closeOutcomeRows)
    const outcomeNorm = String(outcome).toLowerCase()
    const outcomeAllowed = validCloseIds.some((id) => id.toLowerCase() === outcomeNorm)
    if (!outcomeAllowed) {
      return NextResponse.json({ error: 'Invalid outcome' }, { status: 400 })
    }

    if (outcomeNorm === 'insurance_follow_up' && !follow_up_date) {
      return NextResponse.json(
        { error: 'follow_up_date is required for insurance follow-up' },
        { status: 400 }
      )
    }

    // Typed as local wall time ("2026-12-30T10:00"): it is the company's clock, never the server's.
    const followUpDateTime = follow_up_date
      ? /(Z|[+-]\d{2}:?\d{2})$/.test(follow_up_date) ? new Date(follow_up_date) : fromZonedTime(follow_up_date, orgTimeZone(orgForOutcomes?.timezone))
      : null
    if (outcomeNorm === 'insurance_follow_up' && (!followUpDateTime || Number.isNaN(followUpDateTime.getTime()))) {
      return NextResponse.json({ error: 'Invalid follow_up_date' }, { status: 400 })
    }

    // Checked before anything is saved: a refused form leaves nothing behind.
    if (Boolean(body.knockback_reason) !== Boolean(body.knockback_follow_up_months)) {
      return NextResponse.json({ error: 'Knockback requires both a reason and follow-up months (2, 4, or 6)' }, { status: 400 })
    }

    if (!closeAppointmentId && !scheduledAppointmentId) {
      return NextResponse.json(
        { error: 'close_appointment_id or scheduled_appointment_id is required' },
        { status: 400 }
      )
    }

    const { data: opportunity, error: oppError } = await admin
      .from('opportunities')
      .select('id, org_id, owner_user_id, lead_id, status, pipeline_stage')
      .eq('id', opportunityId)
      .eq('org_id', profile.org_id)
      .maybeSingle()

    if (oppError || !opportunity) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    if (await dealHiddenFrom(admin, profile, opportunityId)) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    const now = new Date().toISOString()

    // The calendar visit behind the answer: named by the caller, or by the close row.
    let visitId = scheduledAppointmentId ?? null
    if (closeAppointmentId) {
      const { data: row } = await admin.from('close_appointments').select('scheduled_appointment_id').eq('id', closeAppointmentId).eq('opportunity_id', opportunityId).eq('org_id', profile.org_id).maybeSingle()
      visitId = row?.scheduled_appointment_id ?? null
    }
    const { data: visit, error: visitError } = visitId
      ? await admin.from('scheduled_appointments').select('id, scheduled_for, appointment_type, closer_user_id, canvasser_user_id').eq('id', visitId).eq('opportunity_id', opportunityId).eq('org_id', profile.org_id).maybeSingle()
      : { data: null, error: null }
    if (visitError || (!closeAppointmentId && !visit)) {
      return NextResponse.json({ error: 'Scheduled appointment not found' }, { status: 404 })
    }

    // Sold = signed, or work on the books. An approved quote is a yes too: an open answer never takes that back.
    const isSold = async () => (await soldDealIds(admin, profile.org_id, [opportunityId])).has(opportunityId)
    const signed = await isSold()
    if (signed && getCloseOutcomeAction(closeOutcomeRows, outcome) === 'lost') {
      return NextResponse.json({ error: 'This deal is signed, so it can’t be marked “Said no”. If the work is not happening, ask the office to cancel the job.' }, { status: 409 })
    }
    const { data: approved, error: approvedError } = await admin.from('proposals').select('id').eq('org_id', profile.org_id).eq('opportunity_id', opportunityId).eq('status', 'accepted').limit(1)
    if (approvedError) throw new Error(approvedError.message)

    // Every step below may run again: a try that stopped half way is finished by sending the same answer again.
    const saved = await saveCloseAnswer(admin, { orgId: profile.org_id, opportunityId, closeId: closeAppointmentId, visit, outcome, notes, submittedBy: user.id, at: now })
    if ('error' in saved) {
      console.error('close answer not saved', saved.error)
      return NextResponse.json({ error: saved.error }, { status: saved.status })
    }

    const oppUpdate: Record<string, unknown> = {}
    const closeAction = getCloseOutcomeAction(closeOutcomeRows, outcome)
    const insideSalesHandoff = getCloseOutcomeInsideSalesHandoff(closeOutcomeRows, outcome)
    const closesAsSold = closeAction === 'won'
    const closesAsLost = closeAction === 'lost'
    const status = dealStatusAfterCloseAnswer(closeOutcomeRows, outcome, { status: opportunity.status, signed: signed || (closeAction === 'none' && !!approved?.length) })
    const statusNow = status ?? opportunity.status
    const opportunityAlreadyFinal = statusNow === 'won' || statusNow === 'lost'

    const knockbackReason = body.knockback_reason as string | undefined
    const knockbackMonths = typeof body.knockback_follow_up_months === 'number'
      ? body.knockback_follow_up_months
      : null
    const validKnockbackReasons = ['credit_fail', 'not_ready', 'price_objection']
    const validKnockbackMonths = [2, 4, 6]
    const isOnInsurancePipeline =
      String(opportunity.pipeline_stage || '').startsWith('rep_working_insurance') ||
      String(opportunity.pipeline_stage || '').startsWith('inside_sales_insurance')
    const validKnockback =
      knockbackReason &&
      outcomeNorm !== 'insurance_follow_up' &&
      !isOnInsurancePipeline &&
      validKnockbackReasons.includes(knockbackReason) &&
      knockbackMonths &&
      validKnockbackMonths.includes(knockbackMonths)

    if (status && status !== opportunity.status) oppUpdate.status = status
    if (closesAsSold || closesAsLost) {
      // The status says it all.
    } else if (validKnockback && !opportunityAlreadyFinal) {
      const followUpDate = new Date()
      followUpDate.setMonth(followUpDate.getMonth() + knockbackMonths)
      oppUpdate.knockback_reason = knockbackReason
      oppUpdate.knockback_follow_up_months = knockbackMonths
      oppUpdate.pipeline_stage = KNOCKBACK_PIPELINE_PREFIX
      oppUpdate.follow_up_at = followUpDate.toISOString()
      oppUpdate.assigned_user_id = null
    } else if (!opportunityAlreadyFinal && insideSalesHandoff.enabled) {
      const delayDays = insideSalesHandoff.delayDays ?? 0
      const followUpAt = new Date(Date.now() + delayDays * 24 * 60 * 60 * 1000).toISOString()
      oppUpdate.pipeline_stage =
        delayDays > 0 ? REP_WORKING_HANDOFF_PIPELINE_PREFIX : HANDOFF_INSIDE_SALES_PIPELINE_PREFIX
      oppUpdate.assigned_user_id = null
      oppUpdate.follow_up_at = followUpAt
    }
    if (outcomeNorm === 'insurance_follow_up' || outcomeNorm === 'waiting_on_insurance') {
      // An insurance LEAD, not a signed claim: leave insurance_stage alone (a real stage is set by a signed contingency / claim step).
      oppUpdate.job_source = 'insurance'
    }

    const { data: lead } = opportunity.lead_id
      ? await admin.from('leads').select('id, homeowner_name, phone, email, address_text, customer_id, owner_user_id').eq('id', opportunity.lead_id).eq('org_id', profile.org_id).maybeSingle()
      : { data: null }
    // Who ran this visit goes on an open deal, as with every other logged visit; a sold deal, or credit set by hand, stays.
    if (visit?.appointment_type === 'close') {
      try {
        Object.assign(oppUpdate, await visitCreditForDeal(admin, { orgId: profile.org_id, opportunityId, visit, leadSetterId: lead?.owner_user_id }))
      } catch (e) {
        console.error('Sale credit left as it is (could not be read):', e instanceof Error ? e.message : e)
      }
    }

    if (Object.keys(oppUpdate).length > 0) {
      // Only over the status that was read: signed or closed by someone else meanwhile = look again.
      const { data: written, error: dealError } = await admin.from('opportunities').update(oppUpdate).eq('id', opportunityId).eq('org_id', profile.org_id).eq('status', opportunity.status).select('id')
      if (dealError || !written?.length) {
        console.error('close answer: deal not updated', dealError)
        return NextResponse.json({ error: 'Your answer is saved, but the deal was not updated. Send it again.' }, { status: dealError ? 500 : 409 })
      }
      if (status === 'in_progress' && opportunity.status === 'won' && (await isSold())) {
        // Signed in the same moment: the sale stands.
        await admin.from('opportunities').update({ status: 'won' }).eq('id', opportunityId).eq('org_id', profile.org_id).eq('status', 'in_progress')
      }
    }
    if (!opportunityAlreadyFinal) await holdInsideSales(admin, profile.org_id, opportunityId)

    // The visit is closed the way the visit form closes one. Only a close visit's status: an adjuster meeting marked completed pays the
    // person who booked it.
    if (visit?.appointment_type === 'close') {
      const visitStatus = normalizeInspectionOutcomeId(outcome) === 'rescheduled' ? 'cancelled' : appointmentStatusForOutcome(closeOutcomeRows, outcome)
      const { error: visitWriteError } = await admin.from('scheduled_appointments').update({ status: visitStatus }).eq('id', visit.id).eq('org_id', profile.org_id)
      if (visitWriteError) throw new Error(visitWriteError.message)
    }

    // Sold: the deal gets its project, as when a visit is answered "Sale" (one per deal). The job itself waits for the signed agreement.
    if (closesAsSold) {
      await materializeSaleFromInspectionOutcome(admin, profile.org_id, user.id, { outcome: 'sale', opportunityId, leadId: opportunity.lead_id, lead })
    }

    // Once per answer: the id is the answer's (which row, and when it was first said), so sending it again adds no second line or message.
    const once = async (kind: 'activities' | 'notifications', row: Record<string, unknown>) => {
      const { error } = await admin.from(kind).insert({ id: derivedUuid(`close-answer:${saved.id}:${saved.answeredAt}:${kind}`), org_id: profile.org_id, ...row })
      if (error && error.code !== '23505') console.error(`close answer: ${kind} not written`, error.message)
    }
    const label = resolveCloseOutcomeLabel(outcome, closeOutcomeRows)
    await once('activities', {
      opportunity_id: opportunityId,
      lead_id: opportunity.lead_id,
      user_id: profile.id,
      type: 'status_change',
      body: `Close appointment feedback: ${label}${notes ? ` — ${notes}` : ''}`,
    })
    // The setter hears how it went, as after the inspection. No notes: they were written about the customer, not to the setter.
    const setterId = visit?.canvasser_user_id || lead?.owner_user_id
    if (setterId && setterId !== user.id) {
      const customer = lead?.homeowner_name || 'Customer'
      await once('notifications', {
        recipient_user_id: setterId,
        actor_user_id: user.id,
        type: 'inspection_outcome',
        title: `Close visit: ${label} - ${customer}`,
        body: `Customer: ${customer}\nClose visit: ${label}`,
        data: { appointment_id: visit?.id ?? null, opportunity_id: opportunityId, lead_id: opportunity.lead_id, outcome: label },
      })
    }

    // Last: the pop-up stops asking for this visit (or its overdue lock would never let go). While anything above failed, it keeps asking.
    const endPrompt = async () => {
      if (!visit) return
      const { error } = await admin.from('pending_status_prompts').update({ completed: true }).eq('appointment_id', visit.id).eq('org_id', profile.org_id)
      if (error) throw new Error(error.message)
    }

    if (outcomeNorm === 'insurance_follow_up' && followUpDateTime) {
      const leadRow = lead
      const { data: orgRow } = await admin
        .from('orgs')
        .select('default_scheduling_gap_minutes, inspection_feedback_buffer_minutes')
        .eq('id', profile.org_id)
        .single()

      const defaultGap = orgRow?.default_scheduling_gap_minutes ?? 15
      const tableAptTypes = await fetchOrgAppointmentTypesFromTable(admin, profile.org_id)
      const bufferAfter = getCloseSlotBufferAfterFromTable(
        tableAptTypes,
        'insurance_follow_up',
        defaultGap
      )
      const durationMinutes = getCloseSlotDurationFromTable(
        tableAptTypes,
        'insurance_follow_up',
        30
      )

      // The same time booked again (a retry after a lost answer) is the visit already on the calendar.
      const { data: booked } = await admin.from('scheduled_appointments').select('id').eq('org_id', profile.org_id).eq('opportunity_id', opportunityId).eq('appointment_type', 'insurance_follow_up').eq('scheduled_for', followUpDateTime.toISOString()).eq('status', 'scheduled').limit(1)
      if (booked?.length) {
        await endPrompt()
        return NextResponse.json({ success: true, close_appointment_id: saved.id, needs_visit: false })
      }

      const { data: followUpAppointment, error: fuErr } = await admin
        .from('scheduled_appointments')
        .insert({
          org_id: profile.org_id,
          lead_id: opportunity.lead_id,
          opportunity_id: opportunityId,
          closer_user_id: user.id,
          canvasser_user_id: leadRow?.owner_user_id || null,
          scheduled_for: followUpDateTime.toISOString(),
          duration_minutes: durationMinutes,
          buffer_after_minutes: bufferAfter,
          address_text: leadRow?.address_text || null,
          status: 'scheduled',
          notes: `Insurance follow-up after close feedback${notes ? `: ${notes}` : ''}`,
          appointment_type: 'insurance_follow_up',
        })
        .select('id, scheduled_for, duration_minutes, buffer_after_minutes, closer_user_id')
        .single()

      if (fuErr) {
        console.error('insurance follow-up from close feedback', fuErr)
        // Buffer/overlap rejections are user-correctable — surface a 409, not a 500.
        const mapped = mapScheduledAppointmentWriteError(fuErr, fuErr.message)
        return NextResponse.json({ error: mapped.message }, { status: mapped.status })
      }

      if (followUpAppointment?.id) {
        const promptAt = computeInspectionFeedbackPromptAt(
          followUpAppointment.scheduled_for,
          followUpAppointment.duration_minutes || durationMinutes,
          followUpAppointment.buffer_after_minutes ?? bufferAfter,
          orgRow?.inspection_feedback_buffer_minutes ?? 0
        )
        const { error: promptError } = await admin.from('pending_status_prompts').upsert(
          {
            org_id: profile.org_id,
            appointment_id: followUpAppointment.id,
            closer_user_id: followUpAppointment.closer_user_id || user.id,
            prompt_at: promptAt,
            completed: false,
            dismissed: false,
          },
          { onConflict: 'appointment_id' }
        )
        if (promptError) {
          console.error('insurance follow-up prompt from close feedback', promptError)
        }
      }

      const setterId = leadRow?.owner_user_id
      if (setterId && setterId !== user.id) {
        try {
          const { data: setterUser } = await admin
            .from('users')
            .select('email, full_name')
            .eq('id', setterId)
            .eq('org_id', profile.org_id)
            .maybeSingle()
          const customerName = leadRow?.homeowner_name || 'Customer'
          if (setterUser?.email) {
            const whenLabel = followUpDateTime.toLocaleString('en-US', {
              timeZone: 'America/New_York',
              dateStyle: 'full',
              timeStyle: 'short',
            })
            await sendSetterEmail({
              to: setterUser.email,
              recipientUserId: setterId,
              orgId: profile.org_id,
              setterName: setterUser.full_name,
              subject: `Insurance follow-up scheduled: ${customerName}`,
              introHtml: `<p style="color: #374151;">A closer scheduled an insurance follow-up after a close visit.</p>`,
              rows: [
                { label: 'Customer', value: customerName },
                { label: 'Address', value: leadRow?.address_text || 'N/A' },
                { label: 'Scheduled', value: `${whenLabel} ET` },
              ],
            })
          }
        } catch (e) {
          console.error('Setter email (close insurance follow-up):', e)
        }
      }
    }

    await endPrompt()
    revalidatePath(`/opportunities/${opportunityId}`)
    revalidatePath('/opportunities')

    return NextResponse.json({ success: true, close_appointment_id: saved.id, needs_visit: closeOutcomeNeedsVisit(closeOutcomeRows, outcome) })
  } catch (e) {
    console.error('POST /api/close-appointments/submit', e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Internal server error' },
      { status: 500 }
    )
  }
}
