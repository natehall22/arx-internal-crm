import { appointmentHiddenFromCloser } from '@/lib/contact-scope'
import { categoryScopeOf, leadInScope } from '@/lib/category-scope'
import { mapScheduledAppointmentWriteError } from '@/lib/scheduled-appointment-errors'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { getCalendarClient } from '@/lib/calendar/connection'
import type { CalendarEvent } from '@/lib/calendar/provider'
import { computeInspectionFeedbackPromptAt } from '@/lib/scheduling-prompt'
import { sendSetterEmail } from '@/lib/setter-email'
import {
  fetchOrgAppointmentTypesFromTable,
  getCloseSlotBufferAfterFromTable,
  getCloseSlotDurationFromTable,
  getInspectionBufferAfterFromTable,
  getInspectionDurationFromTable,
} from '@/lib/org-appointment-types'
import { formatDateTimeInTimezone } from '@/lib/timezone'
import { inspectionLocalWallClockToUtcIso } from '@/lib/inspection-local-wall-clock'
import { createServiceClient } from '@/lib/supabase/service'
import { moveLeadVisitTime } from '@/lib/lead-visit'
import { linkCloseVisit, saveCloseAnswer } from '@/lib/close-visit'

// Helper to get timezone for user
async function getTimezoneForUser(adminClient: any, userId: string): Promise<string> {
  try {
    const { data: userProfile } = await adminClient
      .from('users')
      .select('team_id')
      .eq('id', userId)
      .single()
    
    if (userProfile?.team_id) {
      const { data: team } = await adminClient
        .from('teams')
        .select('timezone')
        .eq('id', userProfile.team_id)
        .single()
      
      if (team?.timezone) return team.timezone
    }
  } catch {}
  return 'America/New_York'
}

export async function POST(request: NextRequest) {
  try {
    let authContext: Awaited<ReturnType<typeof requireAuthApi>>
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const userId = authContext.authUser.id
    const profile = authContext.profile

    if (!profile.org_id) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 400 })
    }

    const supabase = createServiceClient()

    const body = await request.json()
    const { 
      original_appointment_id,
      new_scheduled_for,
      notes,
    } = body

    if (!original_appointment_id || !new_scheduled_for) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    // Get original appointment with lead info
    const { data: originalAppointment, error: appointmentError } = await supabase
      .from('scheduled_appointments')
      .select('*, leads(homeowner_name, phone, address_text)')
      .eq('id', original_appointment_id)
      .eq('org_id', profile.org_id)
      .single()

    if (appointmentError || !originalAppointment) {
      return NextResponse.json({ error: 'Original appointment not found' }, { status: 404 })
    }
    // A person limited to some work categories reschedules only appointments on leads inside them.
    if (!(await leadInScope(supabase, profile.org_id, categoryScopeOf(profile), originalAppointment.lead_id))) {
      return NextResponse.json({ error: 'Original appointment not found' }, { status: 404 })
    }
    if (await appointmentHiddenFromCloser(supabase, profile, originalAppointment)) {
      return NextResponse.json({ error: 'Original appointment not found' }, { status: 404 })
    }

    // Mark original appointment as cancelled/rescheduled
    await supabase
      .from('scheduled_appointments')
      .update({ 
        status: 'cancelled',
        notes: (originalAppointment.notes || '') + '\nRescheduled to new appointment.'
      })
      .eq('id', original_appointment_id)
      .eq('org_id', profile.org_id)

    // Get the timezone for proper conversion
    const timezone = originalAppointment.closer_user_id 
      ? await getTimezoneForUser(supabase, originalAppointment.closer_user_id)
      : 'America/New_York'
    
    // new_scheduled_for can be either:
    // 1. Local time string: "YYYY-MM-DDTHH:MM" (preferred, from schedule page)
    // 2. ISO string: "YYYY-MM-DDTHH:MM:SS.sssZ" (legacy, from other sources)
    
    let scheduledForISO: string
    let localDateTimeStr: string
    
    if (new_scheduled_for.includes('Z') || new_scheduled_for.includes('+')) {
      // It's already an ISO/UTC string - use as-is for storage
      scheduledForISO = new_scheduled_for
      // For display/calendar, we'll need to convert - but this is the legacy path
      localDateTimeStr = new_scheduled_for.slice(0, 16) // Best effort
    } else {
      // Local wall-clock string "YYYY-MM-DDTHH:MM" in the assigned closer's team timezone.
      // Use the same conversion as canvass / iOS scheduling (see inspectionLocalWallClockToUtcIso).
      localDateTimeStr =
        new_scheduled_for.length === 16
          ? new_scheduled_for
          : new_scheduled_for.slice(0, 16)
      scheduledForISO = inspectionLocalWallClockToUtcIso(localDateTimeStr, timezone)
    }
    
    const newScheduledDate = new Date(scheduledForISO)

    const { data: orgRow } = await supabase
      .from('orgs')
      .select('inspection_feedback_buffer_minutes, default_scheduling_gap_minutes')
      .eq('id', profile.org_id)
      .single()

    const orgFeedbackBuffer = orgRow?.inspection_feedback_buffer_minutes ?? 0
    const defaultGap = orgRow?.default_scheduling_gap_minutes ?? 15
    const typeKey =
      (originalAppointment as { appointment_type?: string | null }).appointment_type || 'inspection'

    const tableAptRows = await fetchOrgAppointmentTypesFromTable(supabase, profile.org_id)
    const fallbackDur = originalAppointment.duration_minutes ?? 60
    let newSlotDuration = fallbackDur
    if (typeKey === 'inspection' || !typeKey) {
      newSlotDuration = getInspectionDurationFromTable(tableAptRows, fallbackDur)
    } else if (typeKey === 'close') {
      newSlotDuration = getCloseSlotDurationFromTable(tableAptRows, 'close', fallbackDur)
    } else if (typeKey === 'follow_up') {
      newSlotDuration = getCloseSlotDurationFromTable(tableAptRows, 'follow_up', fallbackDur)
    } else if (typeKey === 'insurance_follow_up') {
      newSlotDuration = getCloseSlotDurationFromTable(tableAptRows, 'insurance_follow_up', fallbackDur)
    }

    let bufferAfter = defaultGap
    if (typeKey === 'inspection' || !typeKey) {
      bufferAfter = getInspectionBufferAfterFromTable(tableAptRows, defaultGap)
    } else if (typeKey === 'close') {
      bufferAfter = getCloseSlotBufferAfterFromTable(tableAptRows, 'close', defaultGap)
    } else if (typeKey === 'follow_up') {
      bufferAfter = getCloseSlotBufferAfterFromTable(tableAptRows, 'follow_up', defaultGap)
    } else if (typeKey === 'insurance_follow_up') {
      bufferAfter = getCloseSlotBufferAfterFromTable(tableAptRows, 'insurance_follow_up', defaultGap)
    } else {
      bufferAfter = getInspectionBufferAfterFromTable(tableAptRows, defaultGap)
    }

    // Create new appointment with same setter (ensure closer is set so feedback prompts can be created)
    const { data: newAppointment, error: createError } = await supabase
      .from('scheduled_appointments')
      .insert({
        org_id: profile.org_id,
        lead_id: originalAppointment.lead_id,
        opportunity_id: originalAppointment.opportunity_id,
        closer_user_id: originalAppointment.closer_user_id || userId,
        canvasser_user_id: originalAppointment.canvasser_user_id,
        scheduled_for: scheduledForISO,
        duration_minutes: newSlotDuration,
        buffer_after_minutes: bufferAfter,
        status: 'scheduled',
        address_text: originalAppointment.address_text,
        notes: notes || `Rescheduled from ${formatDateTimeInTimezone(originalAppointment.scheduled_for)} ET`,
        appointment_type: typeKey,
      })
      .select()
      .single()

    if (createError) {
      console.error('Create appointment error:', createError)
      // Buffer/overlap rejections are user-correctable — surface a 409, not a 500.
      const mapped = mapScheduledAppointmentWriteError(
        createError,
        'Failed to create new appointment'
      )
      return NextResponse.json({ error: mapped.message }, { status: mapped.status })
    }
    await moveLeadVisitTime(supabase, profile.org_id, originalAppointment, scheduledForISO)

    // Sync to closer's Google Calendar
    let calendarSynced = false
    let googleEventId: string | null = null
    
    if (originalAppointment.closer_user_id) {
      const calendar = await getCalendarClient(supabase, originalAppointment.closer_user_id)
      
      if (calendar) {
        try {
          // Delete the old calendar event first
          if (originalAppointment.google_event_id) {
            try {
              await calendar.deleteEvent(originalAppointment.google_event_id)
            } catch (deleteError) {
              console.error('Failed to delete old calendar event:', deleteError)
              // Continue anyway - the old event might already be deleted
            }
          }
          
          // Use the local time string for Google Calendar (with timezone)
          // localDateTimeStr is in format "YYYY-MM-DDTHH:MM"
          const startDateTime = `${localDateTimeStr}:00`
          
          // Calculate end time by parsing the local time and adding duration
          const [datePart, timePart] = localDateTimeStr.split('T')
          const timeOnly = timePart?.split(':') || ['00', '00']
          let endHour = parseInt(timeOnly[0], 10)
          let endMin = parseInt(timeOnly[1], 10) + newSlotDuration
          
          // Handle minute overflow
          while (endMin >= 60) {
            endMin -= 60
            endHour += 1
          }
          
          const endDateTime = `${datePart}T${String(endHour).padStart(2, '0')}:${String(endMin).padStart(2, '0')}:00`
          
          // Get lead's canvass notes for the calendar event
          const { data: leadData } = await supabase
            .from('leads')
            .select('canvass_notes')
            .eq('id', originalAppointment.lead_id)
            .single()
          
          let setterInviteEmail: string | null = null
          const setterId = originalAppointment.canvasser_user_id
          const closerId = originalAppointment.closer_user_id
          if (setterId && closerId && setterId !== closerId) {
            const { data: setterRow } = await supabase
              .from('users')
              .select('email')
              .eq('id', setterId)
              .maybeSingle()
            if (setterRow?.email && String(setterRow.email).includes('@')) {
              setterInviteEmail = setterRow.email
            }
          }

          const event: CalendarEvent = {
            summary: `Inspection: ${originalAppointment.leads?.homeowner_name || 'Customer'} (Rescheduled)`,
            description: [
              `Customer: ${originalAppointment.leads?.homeowner_name || 'N/A'}`,
              originalAppointment.leads?.phone ? `Phone: ${originalAppointment.leads.phone}` : '',
              originalAppointment.leads?.address_text ? `Address: ${originalAppointment.leads.address_text}` : '',
              '',
              leadData?.canvass_notes ? `Canvass Notes:\n${leadData.canvass_notes}` : '',
              notes ? `Reschedule Notes:\n${notes}` : '',
            ].filter(line => line !== undefined && line !== '').join('\n').trim(),
            location: originalAppointment.leads?.address_text || originalAppointment.address_text || undefined,
            start: {
              dateTime: startDateTime,
              timeZone: timezone,
            },
            end: {
              dateTime: endDateTime,
              timeZone: timezone,
            },
            attendees: setterInviteEmail ? [{ email: setterInviteEmail }] : undefined,
          }
          
          const createdEvent = await calendar.createEvent(
            event,
            'primary',
            setterInviteEmail ? 'all' : 'none'
          )
          googleEventId = createdEvent.id || null
          calendarSynced = true
          
          // Update appointment with Google event ID
          await supabase
            .from('scheduled_appointments')
            .update({ google_event_id: googleEventId })
            .eq('id', newAppointment.id)
        } catch (calendarError) {
          console.error('Calendar sync error:', calendarError)
        }
      }
    }

    if (typeKey === 'close' && originalAppointment.opportunity_id) {
      // A moved close visit is a close answer: on the inspection log it would read as the deal's newest inspection result.
      const opportunityId: string = originalAppointment.opportunity_id
      const saved = await saveCloseAnswer(supabase, { orgId: profile.org_id, opportunityId, visit: originalAppointment, outcome: 'rescheduled', notes: notes || null, submittedBy: userId, at: new Date().toISOString() }).catch((e: Error) => ({ error: e.message, status: 500 }))
      if ('error' in saved) console.error('Reschedule: close answer not saved:', saved.error)
      await linkCloseVisit(supabase, { orgId: profile.org_id, opportunityId, fromVisitId: original_appointment_id, scheduledForIso: scheduledForISO }, null, newAppointment.id)
    } else await supabase
      .from('inspection_status_updates')
      .insert({
        org_id: profile.org_id,
        appointment_id: original_appointment_id,
        opportunity_id: originalAppointment.opportunity_id,
        lead_id: originalAppointment.lead_id,
        closer_user_id: userId,
        setter_user_id: originalAppointment.canvasser_user_id,
        outcome: 'rescheduled',
        notes: `Rescheduled to ${new Date(new_scheduled_for).toLocaleDateString()}`,
      })

    // Mark pending prompt as completed
    await supabase
      .from('pending_status_prompts')
      .update({ completed: true })
      .eq('appointment_id', original_appointment_id)

    // Queue inspection feedback at appointment start (aligns with round-robin + status route)
    const { data: orgForPrompt } = await supabase
      .from('orgs')
      .select('inspection_feedback_buffer_minutes')
      .eq('id', profile.org_id)
      .single()
    const durationMin = newAppointment.duration_minutes || 60
    const bufferAfterNew = newAppointment.buffer_after_minutes ?? 0
    const orgFb = orgForPrompt?.inspection_feedback_buffer_minutes ?? 0
    const closerForPrompt = newAppointment.closer_user_id || userId
    const promptAt = computeInspectionFeedbackPromptAt(
      newAppointment.scheduled_for,
      durationMin,
      bufferAfterNew,
      orgFb
    )
    await supabase.from('pending_status_prompts').upsert(
      {
        org_id: profile.org_id,
        appointment_id: newAppointment.id,
        closer_user_id: closerForPrompt,
        prompt_at: promptAt,
        completed: false,
        dismissed: false,
      },
      { onConflict: 'appointment_id' }
    )

    // Notify setter about reschedule
    const notificationData = {
      original_appointment_id,
      new_appointment_id: newAppointment.id,
      lead_id: originalAppointment.lead_id,
      opportunity_id: originalAppointment.opportunity_id,
    }
    
    const rescheduleMessage = `Appointment with ${originalAppointment.leads?.homeowner_name || 'customer'} has been rescheduled to ${formatDateTimeInTimezone(scheduledForISO)} ET`
    
    // Notifications never block the reschedule, but a failed insert is logged (it used to
    // write a non-existent `user_id` column and drop every setter notification silently).
    const notify = async (recipientUserId: string, title: string) => {
      const { error: notifyError } = await supabase.from('notifications').insert({
        org_id: profile.org_id,
        recipient_user_id: recipientUserId,
        actor_user_id: userId,
        type: 'reschedule',
        title,
        body: rescheduleMessage,
        data: notificationData,
      })
      if (notifyError) {
        console.error('Reschedule notification insert failed:', notifyError.message)
      }
    }

    if (originalAppointment.canvasser_user_id) {
      await notify(originalAppointment.canvasser_user_id, 'Appointment Rescheduled')

      if (originalAppointment.canvasser_user_id !== userId) {
        try {
          const { data: setterUser } = await supabase
            .from('users')
            .select('email, full_name')
            .eq('id', originalAppointment.canvasser_user_id)
            .single()
          const { data: closerProfile } = await supabase
            .from('users')
            .select('full_name')
            .eq('id', userId)
            .single()
          if (setterUser?.email) {
            await sendSetterEmail({
              to: setterUser.email,
              recipientUserId: originalAppointment.canvasser_user_id,
              orgId: profile.org_id,
              setterName: setterUser.full_name,
              subject: `Inspection rescheduled: ${originalAppointment.leads?.homeowner_name || 'Customer'}`,
              introHtml: `<p style="color: #374151;">${closerProfile?.full_name || 'Your closer'} rescheduled an inspection to a new time.</p>`,
              rows: [
                {
                  label: 'New date & time',
                  value: newScheduledDate.toLocaleString('en-US', {
                    timeZone: 'America/New_York',
                    dateStyle: 'full',
                    timeStyle: 'short',
                  }) + ' ET',
                },
                {
                  label: 'Address',
                  value:
                    originalAppointment.leads?.address_text ||
                    originalAppointment.address_text ||
                    'N/A',
                },
              ],
            })
          }
        } catch (e) {
          console.error('Reschedule setter email failed:', e)
        }
      }
      
      // Get setter's manager and notify them
      const { data: setter } = await supabase
        .from('users')
        .select('team_id')
        .eq('id', originalAppointment.canvasser_user_id)
        .single()
      
      if (setter?.team_id) {
        // Find team manager
        const { data: teamManagers } = await supabase
          .from('users')
          .select('id')
          .eq('team_id', setter.team_id)
          .in('role', ['sales_manager', 'regional_manager', 'admin'])
          .neq('id', userId)
        
        for (const manager of teamManagers || []) {
          await notify(manager.id, 'Team Appointment Rescheduled')
        }
      }
    }
    
    // Notify closer's manager if different from setter's manager
    if (originalAppointment.closer_user_id) {
      const { data: closer } = await supabase
        .from('users')
        .select('team_id')
        .eq('id', originalAppointment.closer_user_id)
        .single()
      
      if (closer?.team_id) {
        const { data: closerManagers } = await supabase
          .from('users')
          .select('id')
          .eq('team_id', closer.team_id)
          .in('role', ['sales_manager', 'regional_manager', 'admin'])
          .neq('id', userId)
        
        for (const manager of closerManagers || []) {
          await notify(manager.id, 'Team Appointment Rescheduled')
        }
      }
    }

    // Create activity
    await supabase
      .from('activities')
      .insert({
        org_id: profile.org_id,
        opportunity_id: originalAppointment.opportunity_id,
        lead_id: originalAppointment.lead_id,
        user_id: userId,
        type: 'status_change',
        body: `Appointment rescheduled to ${formatDateTimeInTimezone(scheduledForISO)} ET`,
      })

    return NextResponse.json({ 
      success: true, 
      new_appointment: newAppointment,
    })

  } catch (error) {
    console.error('Reschedule error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
