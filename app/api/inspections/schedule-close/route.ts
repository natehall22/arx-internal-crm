import { appointmentHiddenFromCloser } from '@/lib/contact-scope'
import { mapScheduledAppointmentWriteError } from '@/lib/scheduled-appointment-errors'
import { sessionUserRefusal } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCalendarClient } from '@/lib/calendar/connection'
import type { CalendarEvent } from '@/lib/calendar/provider'
import { sendSetterEmail } from '@/lib/setter-email'
import { assignNextAvailableCloser, getDefaultTeam } from '@/lib/round-robin'
import {
  fetchOrgAppointmentTypesFromTable,
  getCloseSlotBufferAfterFromTable,
  getCloseSlotDurationFromTable,
} from '@/lib/org-appointment-types'
import { fromZonedTime } from 'date-fns-tz'
import { orgTimeZone } from '@/lib/timezone'
import { getUserMfaChecked } from '@/lib/mfa-server'
import { dealHiddenFrom } from '@/lib/category-scope'
import { claimCloseVisit, dropCloseClaim, linkCloseVisit, mayBookNextVisit, nextVisitPeople } from '@/lib/close-visit'

/** Setter = canvasser on the inspection appt, else lead owner. Inspector = inspection closer (prior visit). */
async function resolveSetterAndInspectorDisplayNames(
  admin: ReturnType<typeof createServiceClient>,
  originalAppointment: {
    canvasser_user_id: string | null
    closer_user_id: string | null
    leads?: { owner_user_id?: string | null } | null
  }
): Promise<{ setterName: string | null; inspectorName: string | null }> {
  const lead = originalAppointment.leads
  const setterId =
    originalAppointment.canvasser_user_id || lead?.owner_user_id || null
  const inspectorId = originalAppointment.closer_user_id || null

  const rawIds = [setterId, inspectorId].filter((id): id is string => Boolean(id))
  const ids = rawIds.filter((id, i) => rawIds.indexOf(id) === i)
  if (ids.length === 0) return { setterName: null, inspectorName: null }

  const { data: rows } = await admin.from('users').select('id, full_name').in('id', ids)
  const map = new Map((rows || []).map((u) => [u.id, u.full_name as string | null]))

  return {
    setterName: setterId ? map.get(setterId) ?? null : null,
    inspectorName: inspectorId ? map.get(inspectorId) ?? null : null,
  }
}

function buildCloseCalendarDescription(params: {
  customerName: string
  address: string
  notes?: string | null
  setterName: string | null
  inspectorName: string | null
}): string {
  const lines = [
    `Customer: ${params.customerName}`,
    params.address ? `Address: ${params.address}` : '',
    params.setterName ? `Setter: ${params.setterName}` : '',
    params.inspectorName ? `Inspector: ${params.inspectorName}` : '',
    params.notes ? `Notes: ${params.notes}` : '',
  ].filter(Boolean)
  return lines.join('\n')
}

/** The closer's team zone when set, else the company's (`orgs.timezone`). */
async function getTimezoneForCloser(admin: ReturnType<typeof createServiceClient>, userId: string, companyZone: string): Promise<string> {
  try {
    const { data: userProfile } = await admin.from('users').select('team_id').eq('id', userId).single()
    if (userProfile?.team_id) {
      const { data: team } = await admin.from('teams').select('timezone').eq('id', userProfile.team_id).single()
      if (team?.timezone) return team.timezone
    }
  } catch {
    /* default */
  }
  return companyZone
}

/** Event on closer's primary calendar; setter gets a Google invite when email differs from closer. */
async function upsertCloseEventOnCloserCalendar(
  admin: ReturnType<typeof createServiceClient>,
  params: {
    orgId: string
    closerUserId: string
    localDateTimeStr: string
    closeDurationMinutes: number
    summary: string
    description: string
    location: string
    setterUserId: string | null
    scheduledAppointmentId: string
    /** The company's zone (`orgs.timezone`): fallback when the closer's team has none. */
    companyZone: string
  }
): Promise<string | null> {
  const calendar = await getCalendarClient(admin, params.closerUserId)
  if (!calendar) {
    console.error(
      'upsertCloseEventOnCloserCalendar: no calendar connected for closer — calendar will not sync',
      params.closerUserId
    )
    return null
  }
  const timezone = await getTimezoneForCloser(admin, params.closerUserId, params.companyZone)

  const [datePart, timePart] = params.localDateTimeStr.split('T')
  const timeOnly = timePart?.split(':') || ['00', '00']
  let endHour = parseInt(timeOnly[0], 10)
  let endMin = parseInt(timeOnly[1], 10) + params.closeDurationMinutes
  while (endMin >= 60) {
    endMin -= 60
    endHour += 1
  }
  const startDateTime = `${params.localDateTimeStr}:00`
  const endDateTime = `${datePart}T${String(endHour).padStart(2, '0')}:${String(endMin).padStart(2, '0')}:00`

  let setterEmail: string | null = null
  if (params.setterUserId && params.setterUserId !== params.closerUserId) {
    const { data: setterRow } = await admin.from('users').select('email').eq('id', params.setterUserId).maybeSingle()
    if (setterRow?.email && String(setterRow.email).includes('@')) {
      setterEmail = setterRow.email
    }
  }

  const event: CalendarEvent = {
    summary: params.summary,
    description: params.description,
    location: params.location || undefined,
    start: { dateTime: startDateTime, timeZone: timezone },
    end: { dateTime: endDateTime, timeZone: timezone },
    attendees: setterEmail ? [{ email: setterEmail }] : undefined,
  }

  try {
    const createdEv = await calendar.createEvent(
      event,
      'primary',
      setterEmail ? 'all' : 'none'
    )
    if (createdEv?.id) {
      await admin
        .from('scheduled_appointments')
        .update({ google_event_id: createdEv.id })
        .eq('id', params.scheduledAppointmentId)
        .eq('org_id', params.orgId)
      return createdEv.id
    }
  } catch (e) {
    console.error('upsertCloseEventOnCloserCalendar failed:', e)
  }
  return null
}

/**
 * Book a deal's close visit: from the visit just answered (an inspection or an earlier close visit), or from the deal itself when no visit
 * is on the calendar. The same visit booked twice for the same time (double tap, retry) is one booking.
 */
export async function POST(request: NextRequest) {
  // Held while the visit is being booked; dropped on every way out that booked nothing.
  let drop = async () => {}
  try {
    const authClient = createServerClient()
    const admin = createServiceClient()

    const {
      data: { user },
    } = await getUserMfaChecked(authClient)
    // Deactivated / other-company person = 401 (the one gate, lib/supabase/active-session.ts).
    const refusal = user ? await sessionUserRefusal(user.id) : null
    if (refusal === 'company_unavailable') return companyLookupUnavailableResponse()
    if (!user || refusal) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await request.json()
    const {
      original_appointment_id,
      opportunity_id: dealIdBody,
      scheduled_for,
      notes,
      use_round_robin,
      team_id: teamIdOverride,
      closer_user_id: closerUserIdBody,
    } = body as {
      original_appointment_id?: string
      /** With no visit to book from: the deal. */
      opportunity_id?: string
      scheduled_for: string
      notes?: string
      /** Use team round-robin (same as canvass / scheduling) to assign the closer — recommended from inspection feedback "Moving to Close". */
      use_round_robin?: boolean
      team_id?: string
      /** When not using round-robin: assign this org closer (same as canvass individual). Omit to use the current user as closer. */
      closer_user_id?: string
    }

    if ((!original_appointment_id && !dealIdBody) || !scheduled_for) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    // Service role: same as /api/inspections/status — RLS + missing public.users rows caused "Profile not found".
    const { data: profile, error: profileError } = await admin
      .from('users')
      .select('*')
      .eq('id', user.id)
      .maybeSingle()
    if (profileError) {
      console.error('Schedule close profile read:', profileError)
      return NextResponse.json({ error: 'Could not load your profile. Try again.' }, { status: 500 })
    }

    // No profile row = no company. The old "self-heal" here took the company from whatever appointment/lead id the
    // request named and acted (and tried to create a user) inside THAT company — a cross-company hole on a shared
    // database. A user without a profile is now refused, like everywhere requireAuth runs.
    if (!profile?.org_id) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 400 })
    }

    // The visit it is booked from (admin avoids RLS gaps vs anon client), else the deal's own people and address.
    let originalAppointment: any = null
    let deal: any = null
    if (original_appointment_id) {
      const { data, error: appointmentError } = await admin
        .from('scheduled_appointments')
        .select('*, leads(*)')
        .eq('id', original_appointment_id)
        .eq('org_id', profile.org_id)
        .single()
      if (appointmentError || !data || (await appointmentHiddenFromCloser(admin, profile, data))) {
        return NextResponse.json({ error: 'Original appointment not found' }, { status: 404 })
      }
      originalAppointment = data
      if (data.opportunity_id) deal = (await admin.from('opportunities').select('owner_user_id, setter_user_id').eq('id', data.opportunity_id).eq('org_id', profile.org_id).maybeSingle()).data
    } else {
      deal = (await admin.from('opportunities').select('id, lead_id, owner_user_id, setter_user_id, address_text, leads(*)').eq('id', dealIdBody!).eq('org_id', profile.org_id).maybeSingle()).data
      if (!deal || (await dealHiddenFrom(admin, profile, deal.id))) {
        return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
      }
      originalAppointment = { opportunity_id: deal.id, lead_id: deal.lead_id, closer_user_id: deal.owner_user_id, canvasser_user_id: deal.setter_user_id, address_text: deal.address_text, leads: deal.leads }
    }
    if (!(await mayBookNextVisit(admin, profile, nextVisitPeople({ visit: originalAppointment, deal, lead: originalAppointment.leads })))) {
      return NextResponse.json({ error: 'You can’t book visits. Ask the office to book the next one.' }, { status: 403 })
    }
    const defaultNote = !originalAppointment.scheduled_for ? 'Close appointment' : `Close appointment - follow up from ${originalAppointment.appointment_type === 'close' ? 'visit' : 'inspection'} on ${new Date(originalAppointment.scheduled_for).toLocaleDateString()}`

    // Every write below uses the service client (security batch S3): appointments, close rows and notifications to OTHER people
    // carry pay credit or reach someone else's inbox, so they are never written with the caller's own token. Org is from the profile.
    const supabase = admin
    const { data: orgRow } = await admin
      .from('orgs')
      .select('inspection_feedback_buffer_minutes, default_scheduling_gap_minutes, timezone')
      .eq('id', profile.org_id)
      .single()
    // The company's own zone: a typed local time is that company's wall clock, and every label below is shown in it.
    const companyZone = orgTimeZone(orgRow?.timezone)

    const defaultGap = orgRow?.default_scheduling_gap_minutes ?? 15
    const tableTypes = await fetchOrgAppointmentTypesFromTable(admin, profile.org_id)
    const bufferAfter = getCloseSlotBufferAfterFromTable(tableTypes, 'close', defaultGap)
    const closeDurationMinutes = getCloseSlotDurationFromTable(
      tableTypes,
      'close',
      originalAppointment.duration_minutes ?? 60
    )

    const { setterName: setterDisplayName, inspectorName: inspectorDisplayName } =
      await resolveSetterAndInspectorDisplayNames(admin, originalAppointment)

    // Parse the scheduled_for - it's a local time string like "YYYY-MM-DDTHH:MM"
    let scheduledForISO: string
    let localDateTimeStr: string
    
    if (scheduled_for.includes('Z') || scheduled_for.includes('+')) {
      scheduledForISO = scheduled_for
      localDateTimeStr = scheduled_for.slice(0, 16)
    } else {
      localDateTimeStr = scheduled_for.length === 16 ? scheduled_for : scheduled_for.slice(0, 16)
      const [datePart, timePart] = localDateTimeStr.split('T')
      const [year, month, day] = datePart.split('-').map(Number)
      const [hour, minute] = timePart.split(':').map(Number)
      const wall = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`
      scheduledForISO = fromZonedTime(wall, companyZone).toISOString()
    }

    let closeAppointment: any = null

    // One booking per visit and time, taken before any calendar is touched. A visit with no deal has no close row to hold.
    const booking = originalAppointment.opportunity_id
      ? { orgId: profile.org_id as string, opportunityId: originalAppointment.opportunity_id as string, fromVisitId: original_appointment_id ?? null, scheduledForIso: new Date(scheduledForISO).toISOString() }
      : null
    const claim = booking ? await claimCloseVisit(admin, booking) : null
    if (claim?.kind === 'booked') {
      return NextResponse.json({ success: true, already_booked: true, appointment: { id: claim.visitId } })
    }
    if (claim?.kind === 'busy') {
      return NextResponse.json({ error: 'This visit is being booked right now. Open the deal to check before booking again.' }, { status: 409 })
    }
    const claimId = claim?.kind === 'claimed' ? claim.id : null
    drop = () => dropCloseClaim(admin, profile.org_id, claimId)
    const link = async (visitId: string) => {
      drop = async () => {}
      if (booking) await linkCloseVisit(admin, booking, claimId, visitId)
    }

    if (use_round_robin) {
      const { data: inspectionCloser } = await admin
        .from('users')
        .select('team_id')
        .eq('id', originalAppointment.closer_user_id)
        .eq('org_id', profile.org_id)
        .maybeSingle()

      const { data: inspectorProfile } = await admin
        .from('users')
        .select('team_id')
        .eq('id', user.id)
        .maybeSingle()

      const teamId =
        teamIdOverride ||
        inspectionCloser?.team_id ||
        inspectorProfile?.team_id ||
        (await getDefaultTeam(admin, profile.org_id))

      if (!teamId) {
        await drop()
        return NextResponse.json(
          {
            error:
              'No team found for round-robin. Assign the inspection closer to a team, or pass team_id.',
          },
          { status: 400 }
        )
      }

      const scheduledForDate = new Date(scheduledForISO)
      const assignment = await assignNextAvailableCloser(
        admin,
        teamId,
        scheduledForDate,
        closeDurationMinutes,
        originalAppointment.lead_id,
        originalAppointment.opportunity_id || undefined,
        originalAppointment.address_text || originalAppointment.leads?.address_text || undefined,
        originalAppointment.canvasser_user_id,
        profile.org_id,
        undefined,
        {
          homeownerName: originalAppointment.leads?.homeowner_name,
          phone: originalAppointment.leads?.phone,
          notes: notes || undefined,
          setterName: setterDisplayName,
          inspectorName: inspectorDisplayName,
          eventLabel: 'close',
        },
        orgRow?.default_scheduling_gap_minutes ?? 15,
        bufferAfter
      )

      if (!assignment.success || !assignment.appointmentId) {
        await drop()
        return NextResponse.json(
          { error: assignment.error || 'No available closer for this time slot' },
          { status: 409 }
        )
      }

      await link(assignment.appointmentId)
      const closeNotes = notes || defaultNote

      const { error: patchErr } = await admin
        .from('scheduled_appointments')
        .update({
          appointment_type: 'close',
          notes: closeNotes,
          buffer_after_minutes: bufferAfter,
        })
        .eq('id', assignment.appointmentId)
        .eq('org_id', profile.org_id)

      if (patchErr) {
        console.error('Failed to tag round-robin appointment as close:', patchErr)
      }

      const { data: rrAppointment } = await admin
        .from('scheduled_appointments')
        .select('*, leads(homeowner_name, address_text, phone)')
        .eq('id', assignment.appointmentId)
        .eq('org_id', profile.org_id)
        .single()

      closeAppointment = rrAppointment

      const assignedCloserName = assignment.closerName || 'Closer'

      if (originalAppointment.canvasser_user_id && originalAppointment.canvasser_user_id !== user.id) {
        const customerName = originalAppointment.leads?.homeowner_name || 'Customer'
        const customerAddress =
          originalAppointment.leads?.address_text || originalAppointment.address_text || ''

        await supabase.from('notifications').insert({
          org_id: profile.org_id,
          recipient_user_id: originalAppointment.canvasser_user_id,
          actor_user_id: user.id,
          type: 'inspection_outcome',
          title: `Close Appointment Scheduled - ${customerName}`,
          body: `${profile.full_name || 'Rep'} scheduled a close appointment. Assigned closer: ${assignedCloserName}.\n\nCustomer: ${customerName}\nAddress: ${customerAddress}\nScheduled: ${new Date(scheduledForISO).toLocaleString('en-US', { timeZone: companyZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}\n\n${notes ? `Notes: ${notes}` : ''}`,
          data: {
            appointment_id: assignment.appointmentId,
            original_appointment_id,
            opportunity_id: originalAppointment.opportunity_id,
            lead_id: originalAppointment.lead_id,
            closer_name: assignedCloserName,
            round_robin: true,
          },
        })

        try {
          const { data: setterUser } = await supabase
            .from('users')
            .select('email, full_name')
            .eq('id', originalAppointment.canvasser_user_id)
            .eq('org_id', profile.org_id)
            .single()
          if (setterUser?.email) {
            const whenLabel = new Date(scheduledForISO).toLocaleString('en-US', {
              timeZone: companyZone,
              dateStyle: 'full',
              timeStyle: 'short',
            })
            await sendSetterEmail({
              to: setterUser.email,
              recipientUserId: originalAppointment.canvasser_user_id,
              orgId: profile.org_id,
              setterName: setterUser.full_name,
              subject: `Close appointment scheduled: ${customerName}`,
              introHtml: `<p style="color: #374151;">${profile.full_name || 'Your rep'} scheduled a close appointment. <strong>Assigned closer: ${assignedCloserName}</strong>.</p>`,
              rows: [
                { label: 'Customer', value: customerName },
                { label: 'Address', value: customerAddress || 'N/A' },
                { label: 'Scheduled', value: `${whenLabel} ET` },
                ...(notes ? [{ label: 'Notes', value: notes }] : []),
              ],
            })
          }
        } catch (e) {
          console.error('Close appointment setter email failed:', e)
        }
      }

      await supabase.from('activities').insert({
        org_id: profile.org_id,
        opportunity_id: originalAppointment.opportunity_id,
        lead_id: originalAppointment.lead_id,
        user_id: user.id,
        type: 'appointment_scheduled',
        body: `Close appointment scheduled (round-robin → ${assignedCloserName}) for ${new Date(scheduledForISO).toLocaleString('en-US', { timeZone: companyZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${notes ? ` - ${notes}` : ''}`,
      })

      // Round-robin creates the calendar event inside assignNextAvailableCloser; if that failed
      // (token/API), the appointment row may exist without google_event_id — sync here.
      if (!assignment.googleEventId && assignment.closerId && assignment.appointmentId) {
        const customerName = originalAppointment.leads?.homeowner_name || 'Customer'
        const address = originalAppointment.address_text || originalAppointment.leads?.address_text || ''
        const backupEventId = await upsertCloseEventOnCloserCalendar(admin, {
          orgId: profile.org_id,
          closerUserId: assignment.closerId,
          localDateTimeStr,
          companyZone,
          closeDurationMinutes,
          summary: `Close: ${customerName}`,
          description: buildCloseCalendarDescription({
            customerName,
            address,
            notes: closeNotes,
            setterName: setterDisplayName,
            inspectorName: inspectorDisplayName,
          }),
          location: address,
          setterUserId: originalAppointment.canvasser_user_id,
          scheduledAppointmentId: assignment.appointmentId,
        })
        if (backupEventId && closeAppointment && typeof closeAppointment === 'object') {
          closeAppointment = { ...closeAppointment, google_event_id: backupEventId }
        }
      }

      return NextResponse.json({
        success: true,
        appointment: closeAppointment,
        assigned_closer: { id: assignment.closerId, name: assignment.closerName },
        round_robin: true,
        google_calendar_event_id: closeAppointment?.google_event_id ?? assignment.googleEventId ?? null,
      })
    }

    // Manual: assign to a specific closer (or current user) — same as canvass "individual closer"
    let manualCloserId = user.id
    if (closerUserIdBody && typeof closerUserIdBody === 'string') {
      const { data: closerRow } = await admin
        .from('users')
        .select('id, org_id, active')
        .eq('id', closerUserIdBody)
        .maybeSingle()
      if (!closerRow || closerRow.org_id !== profile.org_id || closerRow.active === false) {
        await drop()
        return NextResponse.json({ error: 'Invalid closer for this organization' }, { status: 400 })
      }
      manualCloserId = closerUserIdBody
    }

    const { data: assignedCloserRow } = await admin
      .from('users')
      .select('full_name')
      .eq('id', manualCloserId)
      .single()
    const assignedCloserName = assignedCloserRow?.full_name || 'Closer'

    const { data: insertedClose, error: createError } = await supabase
      .from('scheduled_appointments')
      .insert({
        org_id: profile.org_id,
        lead_id: originalAppointment.lead_id,
        opportunity_id: originalAppointment.opportunity_id,
        closer_user_id: manualCloserId,
        canvasser_user_id: originalAppointment.canvasser_user_id,
        scheduled_for: scheduledForISO,
        duration_minutes: closeDurationMinutes,
        buffer_after_minutes: bufferAfter,
        status: 'scheduled',
        address_text: originalAppointment.address_text,
        notes: notes || defaultNote,
        appointment_type: 'close',
      })
      .select()
      .single()

    if (createError || !insertedClose) {
      await drop()
      console.error('Create close appointment error:', createError)
      // Buffer/overlap rejections are user-correctable — surface a 409, not a 500.
      const mapped = mapScheduledAppointmentWriteError(
        createError ?? {},
        'Failed to create close appointment'
      )
      return NextResponse.json({ error: mapped.message }, { status: mapped.status })
    }

    closeAppointment = insertedClose
    await link(insertedClose.id)

    let manualGoogleCalendarEventId: string | null = null
    {
      const customerName = originalAppointment.leads?.homeowner_name || 'Customer'
      const address = originalAppointment.address_text || originalAppointment.leads?.address_text || ''
      manualGoogleCalendarEventId = await upsertCloseEventOnCloserCalendar(admin, {
        orgId: profile.org_id,
        closerUserId: manualCloserId,
        localDateTimeStr,
        companyZone,
        closeDurationMinutes,
        summary: `Close: ${customerName}`,
        description: buildCloseCalendarDescription({
          customerName,
          address,
          notes: notes || undefined,
          setterName: setterDisplayName,
          inspectorName: inspectorDisplayName,
        }),
        location: address,
        setterUserId: originalAppointment.canvasser_user_id,
        scheduledAppointmentId: closeAppointment.id,
      })
    }

    // Notify the setter about the close appointment (inspector scheduling on behalf of a closer)
    if (originalAppointment.canvasser_user_id && originalAppointment.canvasser_user_id !== user.id) {
      const customerName = originalAppointment.leads?.homeowner_name || 'Customer'
      const customerAddress = originalAppointment.leads?.address_text || originalAppointment.address_text || ''

      await supabase
        .from('notifications')
        .insert({
          org_id: profile.org_id,
          recipient_user_id: originalAppointment.canvasser_user_id,
          actor_user_id: user.id,
          type: 'inspection_outcome',
          title: `Close Appointment Scheduled - ${customerName}`,
          body: `Great news! ${assignedCloserName} has a close appointment scheduled.\n\nCustomer: ${customerName}\nAddress: ${customerAddress}\nScheduled: ${new Date(scheduledForISO).toLocaleString('en-US', { timeZone: companyZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}\n\n${notes ? `Notes: ${notes}` : ''}`,
          data: {
            appointment_id: closeAppointment.id,
            original_appointment_id,
            opportunity_id: originalAppointment.opportunity_id,
            lead_id: originalAppointment.lead_id,
            closer_name: assignedCloserName,
          },
        })

      try {
        const { data: setterUser } = await supabase
          .from('users')
          .select('email, full_name')
          .eq('id', originalAppointment.canvasser_user_id)
          .eq('org_id', profile.org_id)
          .single()
        if (setterUser?.email) {
          const whenLabel = new Date(scheduledForISO).toLocaleString('en-US', {
            timeZone: companyZone,
            dateStyle: 'full',
            timeStyle: 'short',
          })
          await sendSetterEmail({
            to: setterUser.email,
            recipientUserId: originalAppointment.canvasser_user_id,
            orgId: profile.org_id,
            setterName: setterUser.full_name,
            subject: `Close appointment scheduled: ${customerName}`,
            introHtml: `<p style="color: #374151;"><strong>${assignedCloserName}</strong> is assigned for the close appointment (scheduled by ${profile.full_name || 'your team'}).</p>`,
            rows: [
              { label: 'Customer', value: customerName },
              { label: 'Address', value: customerAddress || 'N/A' },
              { label: 'Scheduled', value: `${whenLabel} ET` },
              ...(notes ? [{ label: 'Notes', value: notes }] : []),
            ],
          })
        }
      } catch (e) {
        console.error('Close appointment setter email failed:', e)
      }
    }

    // Create activity record
    await supabase
      .from('activities')
      .insert({
        org_id: profile.org_id,
        opportunity_id: originalAppointment.opportunity_id,
        lead_id: originalAppointment.lead_id,
        user_id: user.id,
        type: 'appointment_scheduled',
        body: `Close appointment for ${assignedCloserName} on ${new Date(scheduledForISO).toLocaleString('en-US', { timeZone: companyZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${notes ? ` - ${notes}` : ''}`,
      })

    return NextResponse.json({
      success: true,
      appointment: closeAppointment,
      assigned_closer: { id: manualCloserId, name: assignedCloserName },
      round_robin: false,
      google_calendar_event_id: manualGoogleCalendarEventId ?? closeAppointment?.google_event_id ?? null,
    })

  } catch (error) {
    await drop().catch(() => {})
    console.error('Schedule close error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
