import { requireAuth } from '@/lib/auth'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { leadVisitState } from '@/lib/lead-visit'
import { AddressAutocompleteInForm } from '@/components/AddressAutocomplete'
import { visibleActivities } from '@/lib/threads/legacy-feed'
import { saleCreditLockBlock } from '@/lib/deal-sale-credit'
import { createServiceClient } from '@/lib/supabase/service'
import Nav from '@/components/Nav'
import { ChevronRight, Pencil, SlidersHorizontal } from 'lucide-react'
import RecordHeader, { RecordFacts } from '@/components/record/RecordHeader'
import ContactActions from '@/components/customer/ContactActions'
import EmailLink from '@/components/EmailLink'
import PhoneLink from '@/components/PhoneLink'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PanelFact } from '@/components/ui/side-panel'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import LeadReferralInfo from '@/components/LeadReferralInfo'
import LeadMore, { NewQuoteButton } from '@/components/leads/LeadMore'
import LocationMap from '@/components/LocationMap'
import { CLOSER_ROLES } from '@/lib/reporting/rankings'
import { isOwnerProfile } from '@/lib/super-admin'
import LeadYardMeasure from '@/components/area-measure/LeadYardMeasure'
import RecordGutters from '@/components/area-measure/RecordGutters'
import CategoryField from '@/components/categories/CategoryField'
import { getCalendarClient } from '@/lib/calendar/connection'
import type { CalendarEvent } from '@/lib/calendar/provider'
import { easternDatetimeLocalToUtcIso } from '@/lib/eastern-datetime'
import { leadOwnerLabel } from '@/lib/lead-owner-display'
import { ensureLeadHasMapPinOrThrow } from '@/lib/lead-map-pin'
import { CREDIT_KEPT_NOTE, creditChange, syncLeadCredit, syncLeadVisits } from '@/lib/lead-credit-sync'
import { pickValidEmail, sendSetterEmail } from '@/lib/setter-email'
import { feedbackHref } from '@/lib/appointment-outcome'
import { userHasSchedulingCreate } from '@/lib/scheduling-create-permission'
import LeadWorkflowInspectionScheduler from '@/components/leads/LeadWorkflowInspectionScheduler'
import {
  mapLatestInspectionByLeadId,
  mapLatestInspectionByOpportunityId,
  mergeEffectiveInspectionFields,
} from '@/lib/effective-inspection-state'
import {
  getInspectionOutcomeConfig,
  inspectionOutcomeDisplayLabel,
  type InspectionOutcomeConfigRow,
} from '@/lib/inspection-outcomes'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { reconcileStaleFormField } from '@/lib/stale-form-field'
import { leadSourceEditOptions, leadSourceLabel } from '@/lib/lead-sources'
import { formatPhone, isPlaceholderEmail } from '@/lib/format'
import { mayReadLead } from '@/lib/contact-scope'
import { tabsFor } from '@/lib/customer-file/access'
import { mayQuote } from '@/lib/customer-file/quote-href'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { dispositionLabel, loadOrgProfile, outcomeLabel, t } from '@/lib/org-profile'

/** May this person start a quote? `mayQuote`, the Customer File's and the builder route's rule. A failed read = no button. */
async function mayQuoteLead(admin: ReturnType<typeof createServiceClient>, profile: Awaited<ReturnType<typeof requireAuth>>['profile']): Promise<boolean> {
  try {
    const perms = await resolveEffectivePermissionNames(admin, profile.id, profile as never)
    const viewer = await resolveThreadViewer(admin, profile as never, perms)
    return mayQuote(tabsFor(viewer, { hasJob: false }), viewer)
  } catch (e) {
    console.error('lead page: quote access not readable', e)
    return false
  }
}

// Helper to convert UTC ISO string to datetime-local format in Eastern time
function toEasternDatetimeLocal(isoString: string | null): string {
  if (!isoString) return ''
  const date = new Date(isoString)
  // Format in Eastern timezone
  const eastern = date.toLocaleString('en-CA', { 
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
  // Convert "2026-02-24, 17:40" to "2026-02-24T17:40"
  return eastern.replace(', ', 'T')
}

function formatEasternDateTime(isoString: string | null): string {
  if (!isoString) return 'N/A'
  return new Date(isoString).toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/New_York',
  })
}

function formatEasternDate(isoString: string | null): string {
  if (!isoString) return 'N/A'
  return new Date(isoString).toLocaleDateString('en-US', {
    timeZone: 'America/New_York',
  })
}

/**
 * Roles allowed to change a lead's setter / closer attribution. Written twice in this file
 * before (render-side `disabled`, and again inside the updateLead server action), which is how
 * the two could silently drift apart — the action's gate is what actually protects the write.
 * The action still re-derives its own boolean from a fresh requireAuth() rather than closing
 * over the rendered one; only the role list is shared.
 */
const LEAD_ATTRIBUTION_EDIT_ROLES = ['admin', 'owner', 'operations', 'regional_manager', 'sales_manager', 'manager']

/** The lead page body, shared by /leads/[id] and the Prospect File (/c/lead/[leadId]). */
export default async function LeadView({
  params,
  embedded = false,
}: {
  params: { id: string }
  /** Inside the Prospect File: no Nav (the file provides it). */
  embedded?: boolean
}) {
  const { profile } = await requireAuth()
  const supabase = createServiceClient()

  const leadQuery = supabase
    .from('leads')
    .select('*, users:users!leads_owner_user_id_fkey(full_name)')
    .eq('id', params.id)
    .eq('org_id', profile.org_id)

  const { data: lead } = await leadQuery.single()

  if (!lead) {
    notFound()
  }

  // Setters / canvassers / closers open only their own leads (lib/contact-scope.ts; same rule as the database).
  if (!(await mayReadLead(supabase, profile, params.id))) {
    notFound()
  }

  const { data: activitiesRaw } = await supabase
    .from('activities')
    .select('*, users:users!activities_user_id_fkey(full_name)')
    .eq('lead_id', params.id)
    .order('created_at', { ascending: false })
  // Same audience rules as the thread (this client skips RLS).
  const activities = await visibleActivities(supabase, profile, activitiesRaw)

  const { data: files } = await supabase
    .from('files')
    .select('*')
    .eq('lead_id', params.id)
    .order('created_at', { ascending: false })

  const { data: opportunity } = await supabase
    .from('opportunities')
    .select('id, lead_id, status, inspection_outcome, inspection_notes, inspection_outcome_at')
    .eq('lead_id', params.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  // Fetch inspection status updates for this lead
  const { data: inspectionUpdates } = await supabase
    .from('inspection_status_updates')
    .select('*, closer:users!inspection_status_updates_closer_user_id_fkey(full_name)')
    .eq('lead_id', params.id)
    .order('created_at', { ascending: false })

  const { data: orgRow } = await supabase
    .from('orgs')
    .select('settings')
    .eq('id', profile.org_id)
    .single()

  // The company's industry profile: its words for statuses, outcomes and dispositions; canvass fields only with door knocking.
  const orgProfile = await loadOrgProfile(supabase, profile.org_id)
  const inspectionOutcomeRows = orgRow?.settings?.inspection_outcomes as
    | InspectionOutcomeConfigRow[]
    | undefined

  const effectiveInspection = (() => {
    if (!opportunity && !(inspectionUpdates && inspectionUpdates.length > 0)) {
      return null
    }
    const byOpp = mapLatestInspectionByOpportunityId(inspectionUpdates || [])
    const byLead = mapLatestInspectionByLeadId(inspectionUpdates || [])
    return mergeEffectiveInspectionFields(
      opportunity || { id: '', lead_id: params.id },
      byOpp,
      byLead
    )
  })()

  const effectiveInspectionOutcomeConfig = effectiveInspection?.inspection_outcome
    ? getInspectionOutcomeConfig(inspectionOutcomeRows, effectiveInspection.inspection_outcome)
    : null

  // Fetch scheduled appointments for this lead to check if inspection was scheduled
  const { data: appointments } = await supabase
    .from('scheduled_appointments')
    .select('id, scheduled_for, status, closer_user_id, appointment_type, opportunity_id')
    .eq('lead_id', params.id)
    .order('scheduled_for', { ascending: false })

  const { data: closers } = await supabase
    .from('users')
    .select('id, full_name, role')
    .eq('org_id', profile.org_id)
    .order('full_name', { ascending: true })

  const leadStatuses = [
    'new',
    'contacted',
    'appointment',
    'inspection',
    'estimate_sent',
    'won',
    'lost',
  ] as const
  // Must cover every value production actually stores, or this <select> renders blank for an
  // unlisted source and the save below writes `source: null`. 'canvass' alone is ~96% of leads
  // and was missing: opening any canvass lead here and hitting save silently erased its source
  // (seen on lead 3e141d02, 2026-09-01). lead.source is unioned in so a value this list has
  // never heard of — the website's free-text sources, a future integration — still round-trips.
  const leadSources = leadSourceEditOptions(lead.source)

  const closerName =
    (closers || []).find((closer: any) => closer.id === lead.closer_user_id)?.full_name ||
    (lead as { closer_display_name?: string | null }).closer_display_name ||
    null

  /** Setter / closer on the lead are synced to opportunities (setter_user_id / owner_user_id) for payroll. */
  const canEditLeadAttribution = LEAD_ATTRIBUTION_EDIT_ROLES.includes(
    profile.role
  )

  const canvassDispositions = [
    { id: 'not_home', label: 'Not home (no contact)' },
    { id: 'bad_roof', label: dispositionLabel(orgProfile, 'bad_roof', 'Bad roof (no contact)') },
    { id: 'renter', label: 'Renter (unqualified conversation)' },
    { id: 'go_back', label: 'Go back (contact)' },
    { id: 'hot_lead', label: 'Hot lead (contact)' },
    { id: 'not_interested', label: 'Not interested (contact)' },
  ]

  // Update basic lead info (name, phone, email, address)
  const updateLeadInfo = async (formData: FormData) => {
    'use server'
    const { profile } = await requireAuth()
    const supabase = createServiceClient()
    
    // Verify user has access to this lead
    const leadQuery = supabase
      .from('leads')
      .select('id')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
    const { data: accessCheck } = await leadQuery.single()
    if (!accessCheck || !(await mayReadLead(supabase, profile, params.id))) return

    const homeownerName = String(formData.get('homeowner_name') ?? '')
    const phone = String(formData.get('phone') ?? '')
    const email = String(formData.get('email') ?? '')
    const addressText = String(formData.get('address_text') ?? '')
    const notes = String(formData.get('notes') ?? '')

    await supabase
      .from('leads')
      .update({
        homeowner_name: homeownerName || null,
        phone: phone || null,
        email: email || null,
        address_text: addressText || null,
        notes: notes || null,
      })
      .eq('id', params.id)

    await supabase.from('activities').insert({
      org_id: profile.org_id,
      lead_id: params.id,
      user_id: profile.id,
      type: 'note',
      body: 'Lead contact information updated',
    })

    revalidatePath(`/leads/${params.id}`)
  }

  const updateLead = async (formData: FormData) => {
    'use server'
    const { profile, authUser } = await requireAuth()
    const supabase = createServiceClient()
    const status = String(formData.get('status') ?? lead.status)
    const source = String(formData.get('source') ?? lead.source ?? '')
    const canvassDisposition = String(formData.get('canvass_disposition') ?? '')
    const closerUserIdRaw = String(formData.get('closer_user_id') ?? '')
    const ownerUserIdFromForm = String(formData.get('owner_user_id') ?? '')
    const canEditAttribution = LEAD_ATTRIBUTION_EDIT_ROLES.includes(
      profile.role
    )
    const inspectionScheduledFor = canEditAttribution
      ? String(formData.get('inspection_scheduled_for') ?? '')
      : ''
    const canvassNotes = String(formData.get('canvass_notes') ?? '')

    const leadQuery = supabase
      .from('leads')
      .select('*')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
    const { data: freshLead } = await leadQuery.single()

    if (!freshLead || !(await mayReadLead(supabase, profile, params.id))) return

    const baseline = (key: string) => String(formData.get(key) ?? '').trim() || null

    // Setter and closer both reassign themselves out from under this form: canvass moves the
    // setter on a stale-pin re-knock, and scheduling round-robin picks the closer. A real change
    // reaches every open deal on the lead, i.e. commission.
    const effectiveSetterId = canEditAttribution
      ? reconcileStaleFormField({
          baseline: baseline('owner_user_id_baseline'),
          submitted: ownerUserIdFromForm.trim() || null,
          current: freshLead.owner_user_id ?? null,
        })
      : freshLead.owner_user_id
    const effectiveCloserId = canEditAttribution
      ? reconcileStaleFormField({
          baseline: baseline('closer_user_id_baseline'),
          submitted: closerUserIdRaw.trim() || null,
          current: freshLead.closer_user_id ?? null,
        })
      : freshLead.closer_user_id
    const effectiveSource = reconcileStaleFormField({
      baseline: baseline('source_baseline'),
      submitted: source || null,
      current: freshLead.source ?? null,
    })

    // When converting to opportunity (status = inspection), require name, phone, and address
    if (status === 'inspection') {
      const missingFields: string[] = []
      if (!freshLead.homeowner_name?.trim()) missingFields.push('Name')
      if (!freshLead.phone?.trim()) missingFields.push('Phone')
      if (!freshLead.address_text?.trim()) missingFields.push('Address')
      
      if (missingFields.length > 0) {
        throw new Error(`Cannot convert to opportunity. Missing required fields: ${missingFields.join(', ')}. Please update the lead info first.`)
      }
    }

    const scheduledForUtcIso = canEditAttribution
      ? easternDatetimeLocalToUtcIso(inspectionScheduledFor)
      : freshLead.inspection_scheduled_for

    const updates: Record<string, any> = {
      status,
      source: effectiveSource,
      canvass_disposition: canvassDisposition || null,
      canvass_notes: canvassNotes || null,
      inspection_scheduled_for: scheduledForUtcIso,
    }

    if (status === 'inspection' && !freshLead.inspection_scheduled_at) {
      updates.inspection_scheduled_at = new Date().toISOString()
    }

    let ensuredPinCoords: { lat: number; lng: number } | null = null
    if (status === 'inspection') {
      ensuredPinCoords = await ensureLeadHasMapPinOrThrow(supabase, {
        id: freshLead.id,
        org_id: profile.org_id,
        address_text: freshLead.address_text,
        lat: freshLead.lat,
        lng: freshLead.lng,
      })
    }

    const prevSetterId = freshLead.owner_user_id ?? null
    const prevCloserId = freshLead.closer_user_id ?? null
    const change = creditChange({ setter: prevSetterId, closer: prevCloserId }, { setter: effectiveSetterId, closer: effectiveCloserId })
    const setterAttributionChanged = 'setter' in change
    const closerAttributionChanged = 'closer' in change
    // Unchanged people are not written back: a re-knock landing during this save keeps its new setter.
    if (setterAttributionChanged) updates.owner_user_id = effectiveSetterId ?? null
    if (closerAttributionChanged) updates.closer_user_id = effectiveCloserId ?? null

    // Moving setter/closer on a lead whose deal is signed changes who gets paid: owners only.
    if (
      canEditAttribution &&
      (setterAttributionChanged || closerAttributionChanged)
    ) {
      const creditBlock = await saleCreditLockBlock(supabase, {
        orgId: profile.org_id,
        leadId: params.id,
        actor: profile as { is_super_admin?: boolean | null; active?: boolean | null },
      })
      if (creditBlock) throw new Error(creditBlock)
    }

    // Deals, projects and booked inspections follow only what this save changed, and never a signed deal (lib/lead-credit-sync.ts).
    // The deals go first: if that fails the lead still holds its old people, so saving again tries the same change again.
    const { kept: keptDeals } = await syncLeadCredit(supabase, { orgId: profile.org_id, leadId: params.id, change })
    const { error: leadError } = await supabase.from('leads').update(updates).eq('id', params.id).eq('org_id', profile.org_id)
    if (leadError) throw new Error('The lead could not be saved. Please try again.')
    await syncLeadVisits(supabase, { orgId: profile.org_id, leadId: params.id, change, kept: keptDeals })

    if (setterAttributionChanged || closerAttributionChanged) {
      const ids = [prevSetterId, prevCloserId, effectiveSetterId, effectiveCloserId].filter(
        (x): x is string => typeof x === 'string'
      )
      const nameById = new Map<string, string>()
      if (ids.length > 0) {
        const { data: nameRows } = await supabase
          .from('users')
          .select('id, full_name')
          .eq('org_id', profile.org_id)
          .in('id', Array.from(new Set(ids)))
        for (const u of nameRows || []) {
          nameById.set(u.id, u.full_name || u.id)
        }
      }
      const fmt = (id: string | null) => (id ? nameById.get(id) || id : '—')
      const parts: string[] = [`Lead attribution updated by ${profile.full_name || profile.id}.`]
      if (setterAttributionChanged) {
        parts.push(`Setter: ${fmt(prevSetterId)} → ${fmt(effectiveSetterId)}.`)
      }
      if (closerAttributionChanged) {
        parts.push(`Closer: ${fmt(prevCloserId)} → ${fmt(effectiveCloserId)}.`)
      }
      if (keptDeals.length > 0) parts.push(CREDIT_KEPT_NOTE)
      await supabase.from('activities').insert({
        org_id: profile.org_id,
        lead_id: params.id,
        user_id: profile.id,
        type: 'note',
        body: parts.join(' '),
      })
    }

    if (ensuredPinCoords) {
      freshLead.lat = ensuredPinCoords.lat
      freshLead.lng = ensuredPinCoords.lng
    }

    // Check if inspection time changed and sync to Google Calendar
    const oldScheduledTime = freshLead.inspection_scheduled_for
    const newScheduledTime = scheduledForUtcIso
    
    if (
      (newScheduledTime && oldScheduledTime !== newScheduledTime) ||
      (closerAttributionChanged && !!effectiveCloserId)
    ) {
      // Find existing appointment for this lead
      const { data: existingAppointment } = await supabase
        .from('scheduled_appointments')
        .select('id, google_event_id, closer_user_id, duration_minutes, scheduled_for, opportunity_id')
        .eq('lead_id', params.id)
        .eq('status', 'scheduled')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      
      // Only a changed closer moves the visit to another rep; a new time alone keeps whoever is running it. A signed deal's visit keeps its people.
      const visitKept = !!existingAppointment?.opportunity_id && keptDeals.includes(existingAppointment.opportunity_id)
      const targetCloserId = (closerAttributionChanged && !visitKept ? effectiveCloserId : existingAppointment?.closer_user_id) || effectiveCloserId || prevCloserId

      if (targetCloserId) {
        // Closer's connected calendar (Google or Outlook)
        const calendar = await getCalendarClient(supabase, targetCloserId, { useExpiredOnRefreshFailure: true })
        
        if (calendar) {
          // Delete old calendar event if exists
          if (existingAppointment?.google_event_id) {
            try {
              await calendar.deleteEvent(existingAppointment.google_event_id)
            } catch (e) {
              console.error('Failed to delete old calendar event:', e)
            }
          }
          
          // Get timezone for closer
          let timezone = 'America/New_York'
          const { data: closerProfile } = await supabase
            .from('users')
            .select('team_id')
            .eq('id', targetCloserId)
            .single()
          
          if (closerProfile?.team_id) {
            const { data: team } = await supabase
              .from('teams')
              .select('timezone')
              .eq('id', closerProfile.team_id)
              .single()
            if (team?.timezone) timezone = team.timezone
          }
          
          // Create new calendar event with local time format
          const localTimeStr = inspectionScheduledFor // Already in YYYY-MM-DDTHH:MM format
          const startDateTime = `${localTimeStr}:00`
          
          const [datePart, timePart] = localTimeStr.split('T')
          const [hourStr, minStr] = timePart.split(':')
          const durationMinutes = existingAppointment?.duration_minutes || 60
          let endHour = parseInt(hourStr, 10)
          let endMin = parseInt(minStr, 10) + durationMinutes
          
          while (endMin >= 60) {
            endMin -= 60
            endHour += 1
          }
          
          const endDateTime = `${datePart}T${String(endHour).padStart(2, '0')}:${String(endMin).padStart(2, '0')}:00`
          
          const isRescheduled = !!newScheduledTime && oldScheduledTime !== newScheduledTime
          const event: CalendarEvent = {
            summary: `Inspection: ${freshLead.homeowner_name || 'Customer'}${isRescheduled ? ' (Rescheduled)' : ''}`,
            description: [
              `Customer: ${freshLead.homeowner_name || 'N/A'}`,
              freshLead.phone ? `Phone: ${formatPhone(freshLead.phone)}` : '',
              freshLead.address_text ? `Address: ${freshLead.address_text}` : '',
              '',
              freshLead.canvass_notes ? `Canvass Notes:\n${freshLead.canvass_notes}` : '',
            ].filter(line => line !== undefined && line !== '').join('\n').trim(),
            location: freshLead.address_text || undefined,
            start: {
              dateTime: startDateTime,
              timeZone: timezone,
            },
            end: {
              dateTime: endDateTime,
              timeZone: timezone,
            },
          }
          
          try {
            const createdEvent = await calendar.createEvent(event)
            
            // Update or create appointment record
            if (existingAppointment) {
              await supabase
                .from('scheduled_appointments')
                .update({
                  scheduled_for: newScheduledTime || existingAppointment.scheduled_for,
                  google_event_id: createdEvent.id,
                  closer_user_id: targetCloserId,
                  ...(setterAttributionChanged && !visitKept ? { canvasser_user_id: effectiveSetterId } : {}),
                })
                .eq('id', existingAppointment.id)
            } else {
              // Create new appointment record
              await supabase
                .from('scheduled_appointments')
                .insert({
                  org_id: profile.org_id,
                  lead_id: params.id,
                  closer_user_id: targetCloserId,
                  canvasser_user_id: effectiveSetterId,
                  scheduled_for: newScheduledTime,
                  duration_minutes: 60,
                  status: 'scheduled',
                  address_text: freshLead.address_text,
                  google_event_id: createdEvent.id,
                })
            }
          } catch (e) {
            console.error('Failed to create calendar event:', e)
          }
        }
      }
    }

    await supabase.from('activities').insert({
      org_id: profile.org_id,
      lead_id: params.id,
      user_id: profile.id,
      type: 'status_change',
      body: `Lead updated: ${status.replace('_', ' ')}`,
    })

    if (status === 'inspection') {
      // Notify managers about the inspection being scheduled
      // Note: Opportunity is now created when inspection outcome is submitted (if configured)
      const recipients = new Set<string>()
      if (profile.manager_user_id) {
        recipients.add(profile.manager_user_id)
        const { data: managerRow } = await supabase
          .from('users')
          .select('manager_user_id')
          .eq('id', profile.manager_user_id)
          .single()

        if (managerRow?.manager_user_id) {
          recipients.add(managerRow.manager_user_id)
        }
      }

      const recipientIds = Array.from(recipients).filter((id) => id !== profile.id)
      if (recipientIds.length > 0) {
        await supabase.from('notifications').insert(
          recipientIds.map((recipientId) => ({
            org_id: profile.org_id,
            recipient_user_id: recipientId,
            actor_user_id: profile.id,
            type: 'inspection_scheduled',
            title: `${t(orgProfile, 'inspection')} scheduled`,
            body: `${freshLead.homeowner_name || 'Lead'} moved to ${t(orgProfile, 'inspection')}.`,
            link_url: `/leads/${params.id}`,
          }))
        )
      }

      // Email the setter when inspection time is first set or changed
      const closerForNotify = effectiveCloserId || prevCloserId
      if (
        scheduledForUtcIso &&
        oldScheduledTime !== scheduledForUtcIso &&
        effectiveSetterId &&
        closerForNotify &&
        effectiveSetterId !== closerForNotify
      ) {
        try {
          let setterTo: string | null = null
          if (effectiveSetterId === profile.id) {
            setterTo = pickValidEmail(profile.email, authUser.email)
          } else {
            const { data: ownerRow } = await supabase
              .from('users')
              .select('email')
              .eq('id', effectiveSetterId)
              .maybeSingle()
            setterTo = pickValidEmail(ownerRow?.email)
          }
          if (setterTo) {
            const [{ data: closerRow }, { data: ownerNameRow }] = await Promise.all([
              supabase.from('users').select('full_name').eq('id', closerForNotify).maybeSingle(),
              supabase.from('users').select('full_name').eq('id', effectiveSetterId).maybeSingle(),
            ])
            await sendSetterEmail({
              to: setterTo,
              recipientUserId: effectiveSetterId,
              orgId: profile.org_id,
              setterName: ownerNameRow?.full_name,
              subject: `🚀 ${freshLead.homeowner_name || 'Customer'} ${t(orgProfile, 'inspection')} Set 🚀`,
              introHtml: `<p style="color:#374151;">Your ${t(orgProfile, 'inspection').toLowerCase()} has been scheduled. Here are the details:</p>`,
              rows: [
                { label: 'Customer', value: freshLead.homeowner_name || 'Unknown' },
                { label: 'Address', value: freshLead.address_text || 'TBD' },
                {
                  label: 'Date & Time',
                  value: `${formatEasternDateTime(scheduledForUtcIso)} ET`,
                },
                { label: 'Inspector / Closer', value: closerRow?.full_name || 'Unassigned' },
              ],
            })
          }
        } catch (e) {
          console.error('Setter confirmation email failed (lead update):', e)
        }
      }
    }

    revalidatePath(`/leads/${params.id}`)
    revalidatePath('/dashboard')
    const { data: linkedOpps } = await supabase.from('opportunities').select('id').eq('lead_id', params.id).eq('org_id', profile.org_id)
    for (const opportunity of linkedOpps || []) {
      revalidatePath(`/opportunities/${opportunity.id}`)
    }
  }

  // Check if user can delete this lead
  const isAdmin = ['admin', 'regional_manager', 'sales_manager', 'manager'].includes(profile.role)
  const isOwner = lead.owner_user_id === profile.id
  const isSignedCustomer = Boolean(lead.installation_agreement_signed_at)
  const canDelete = isSignedCustomer
    ? isOrgSuperuserRoleSlug(profile.role)
    : isAdmin || isOwner

  const canScheduleInspection = await userHasSchedulingCreate(supabase, profile.id, profile)
  const missingInspectionBasics = [
    !String(lead.homeowner_name || '').trim() ? 'name' : null,
    !String(lead.phone || '').trim() ? 'phone' : null,
    !String(lead.address_text || '').trim() ? 'address' : null,
  ].filter((field): field is string => Boolean(field))

  const hasUpdates = Boolean(inspectionUpdates && inspectionUpdates.length > 0)
  const { active: activeInspectionSlot, bookedFor, waitingOnOutcome, logVisit } = leadVisitState(appointments, lead, hasUpdates)
  const hasActiveInspectionSlot = Boolean(activeInspectionSlot)
  const stepName = t(orgProfile, 'inspection')
  const stepWord = stepName.toLowerCase()
  const outcome = effectiveInspection?.inspection_outcome ?? null
  const outcomeText = outcome ? effectiveInspectionOutcomeConfig?.label || outcome.replace(/_/g, ' ') : null
  const due = bookedFor ? new Date(bookedFor).getTime() <= Date.now() : false
  const logHref = logVisit ? feedbackHref({ ...logVisit, lead_id: params.id }) : `/appointments/feedback?lead_id=${params.id}`
  const email = lead.email && !isPlaceholderEmail(lead.email) ? lead.email : null
  const serviceRequested = (lead as { service_requested?: string | null }).service_requested ?? null
  const salesperson = orgProfile.features.canvassing ? 'Closer' : 'Salesperson'

  // "Tue, Dec 29, 2:00 PM"
  const bookedText = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: DEFAULT_TIMEZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const booking = (secondary: boolean) => (
    <LeadWorkflowInspectionScheduler
      secondary={secondary}
      stepWord={t(orgProfile, 'inspection').toLowerCase()}
      leadId={params.id}
      canScheduleInspection={canScheduleInspection}
      hasActiveInspectionSlot={hasActiveInspectionSlot}
      missingFields={missingInspectionBasics}
      activeInspectionLabel={null}
    />
  )
  // The status badge: a booked visit is good news; it only warns once its time has passed with no result.
  const visitStage = lead.status === 'inspection' || lead.status === 'appointment'
  const overdue = waitingOnOutcome && due
  const statusTone = lead.status === 'won' ? 'success' : lead.status === 'lost' ? 'danger' : lead.status === 'new' ? 'info' : visitStage ? (overdue ? 'warning' : 'info') : 'warning'
  const statusText = visitStage && bookedFor && !due ? `${stepName} booked` : lead.status === 'inspection' ? stepName : lead.status.replace('_', ' ').replace(/^./, (c: string) => c.toUpperCase())

  // The ONE next step, from where the lead stands.
  let nextText: string
  let next: React.ReactNode = null
  if (opportunity) {
    nextText = 'This lead has a deal. Carry on there.'
    next = <Link href={`/opportunities/${opportunity.id}`} className={buttonVariants({ className: 'w-full sm:w-auto' })}>Open the deal<ChevronRight aria-hidden="true" className="h-4 w-4" strokeWidth={2} /></Link>
  } else if (lead.status === 'lost') {
    nextText = 'Marked as lost.'
  } else if (waitingOnOutcome) {
    nextText = bookedFor ? `${stepName} ${due ? 'was' : 'is'} booked for ${bookedText(bookedFor)}.` : `Log what you found at the ${stepWord}.`
    next = (
      <Link href={logHref} className={buttonVariants({ variant: due || !bookedFor ? 'primary' : 'secondary', className: 'w-full sm:w-auto' })}>{`Log the ${stepWord}`}</Link>
    )
  } else if (hasActiveInspectionSlot) {
    nextText = bookedFor ? `${stepName} is booked for ${bookedText(bookedFor)}.` : `${stepName} is booked.`
  } else if (missingInspectionBasics.length > 0 && canScheduleInspection) {
    nextText = `Add the ${missingInspectionBasics.join(' and ')} to book the ${stepWord}.`
    next = <a href="#edit-contact" className={buttonVariants({ className: 'w-full sm:w-auto' })}>{`Add ${missingInspectionBasics.join(' and ')}`}</a>
  } else {
    nextText = hasUpdates ? `${stepName} is logged.` : `No ${stepWord} booked yet.`
    next = booking(false)
  }
  // Nothing active on the books = a Book button stays on the page (quieter when something else is the next step).
  const extraBook = !hasActiveInspectionSlot && (Boolean(opportunity) || lead.status === 'lost' || waitingOnOutcome) && canScheduleInspection && missingInspectionBasics.length === 0

  // Quoting without a visit: offered to exactly who may quote (the builder's own rule), so the button never lands on a refused page.
  // Making the deal from here credits the lead's closer, or the person who taps when there is none: so only the closer, a sales person
  // on a lead without one, or an owner (owners sell; 2026-12-28) on any lead gets the button. Everyone else keeps the More item.
  const sells = isOwnerProfile(profile) || (lead.closer_user_id ? lead.closer_user_id === profile.id : CLOSER_ROLES.has(String(profile.role ?? '').toLowerCase().trim()))
  const canQuote = !opportunity && lead.status !== 'lost' && sells && (await mayQuoteLead(supabase, profile))

  const card = 'p-4 sm:p-5'
  const cardTitle = 'text-ui-lg font-semibold text-ink'
  const summary = 'flex min-h-12 cursor-pointer select-none items-center gap-2 text-ui-base font-semibold text-ink'

  return (
    <div className="min-h-screen bg-surface-subtle pb-8">
      {!embedded && <Nav />}
      <RecordHeader
        back={{ href: '/leads', label: 'Leads' }}
        name={lead.homeowner_name || 'No name yet'}
        address={lead.address_text}
        badges={
          <>
            <Badge tone={statusTone}>{statusText}</Badge>
            {serviceRequested ? <span className="text-ui-sm font-semibold text-ink">{serviceRequested}</span> : null}
          </>
        }
        meta={
          <p className="flex flex-wrap items-center gap-x-4 text-ui-base text-ink">
            {lead.phone ? <PhoneLink value={lead.phone} className="inline-flex min-h-tap items-center font-medium text-ink" /> : <span className="text-ink-muted">No phone yet</span>}
            {email ? <EmailLink value={email} className="inline-flex min-h-tap items-center break-all font-medium text-ink" /> : null}
          </p>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2 [&>div:empty]:hidden">
            <ContactActions dealId={opportunity?.id ?? null} phone={lead.phone} email={email} surface="sales" showLog={false} />
            <LeadMore leadId={params.id} hasOpportunity={Boolean(opportunity)} canDelete={canDelete} />
          </div>
        }
      >
        <div className="flex flex-col gap-2 border-t border-surface-line pt-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-ui-base font-semibold text-ink">{nextText}</p>
          {next || extraBook || canQuote ? (
            <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
              {next}{extraBook ? booking(true) : null}
              {canQuote ? <NewQuoteButton leadId={params.id} word={t(orgProfile, 'proposal')} customerName={lead.homeowner_name} customerAddress={lead.address_text} hasPlace={Boolean(lead.address_text?.trim() || (lead.lat && lead.lng))} /> : null}
            </div>
          ) : null}
        </div>
        <RecordFacts>
          {/* A booked visit is already in the sentence above: no second copy of its date. */}
          {outcomeText || !bookedFor ? (
            <PanelFact label={stepName} empty={!outcomeText}>
              {outcomeText ? <span className="capitalize">{outcomeText}</span> : 'Not booked'}
            </PanelFact>
          ) : null}
          <PanelFact label={salesperson} empty={!closerName}>{closerName || 'Unassigned'}</PanelFact>
          {(orgProfile.features.canvassing || lead.owner_user_id) && <PanelFact label="Setter" empty={!lead.owner_user_id}>{leadOwnerLabel(lead)}</PanelFact>}
          <PanelFact label="Source" empty={!lead.source}>{lead.source ? leadSourceLabel(lead.source) : 'Not set'}</PanelFact>
          {/* roofing-ok: behind the canvassing feature switch */}
          {orgProfile.features.canvassing && lead.canvass_disposition ? <PanelFact label="Canvass result"><span className="capitalize">{lead.canvass_disposition.replace('_', ' ')}</span></PanelFact> : null}
        </RecordFacts>
      </RecordHeader>

      {/* The next step in the header is the one filled button: buttons in the cards below are outlines (.file-quiet). */}
      <div className="file-quiet mx-auto grid grid-cols-1 max-w-7xl gap-4 px-4 pt-4 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start">
        <div className="flex min-w-0 flex-col gap-4">
          {hasUpdates && inspectionUpdates && (
            <Card className={card}>
              <h2 className={`${cardTitle} mb-3`}>{stepName}</h2>
              <div className="space-y-4">
                {/* Latest outcome summary */}
                <div className="p-4 rounded-lg bg-gray-50 border">
                  <div className="flex items-center gap-3 mb-2">
                    <span className={`px-3 py-1 rounded-full text-sm font-medium ${
                      inspectionUpdates[0].outcome === 'sale' ? 'bg-green-100 text-green-700' :
                      inspectionUpdates[0].outcome === 'moving_to_close' ? 'bg-emerald-100 text-emerald-700' :
                      inspectionUpdates[0].outcome === 'insurance_follow_up' ? 'bg-cyan-100 text-cyan-700' :
                      inspectionUpdates[0].outcome === 'said_no' ? 'bg-red-100 text-red-700' :
                      inspectionUpdates[0].outcome === 'not_home' ? 'bg-yellow-100 text-yellow-700' :
                      inspectionUpdates[0].outcome === 'needs_repair' ? 'bg-orange-100 text-orange-700' :
                      inspectionUpdates[0].outcome === 'rescheduled' ? 'bg-blue-100 text-blue-700' :
                      inspectionUpdates[0].outcome === 'no_problems_found' ? 'bg-gray-100 text-gray-700' :
                      'bg-gray-100 text-gray-700'
                    }`}>
                      {inspectionUpdates[0].outcome === 'sale' ? 'Sale' :
                       inspectionUpdates[0].outcome === 'moving_to_close' ? 'Moving to Close' :
                       inspectionUpdates[0].outcome === 'insurance_follow_up' ? outcomeLabel(orgProfile, 'insurance_follow_up', 'Insurance Follow Up') :
                       inspectionUpdates[0].outcome === 'said_no' ? 'Said No' :
                       inspectionUpdates[0].outcome === 'not_home' ? 'Not Home' :
                       inspectionUpdates[0].outcome === 'needs_repair' ? outcomeLabel(orgProfile, 'needs_repair', 'Needs Repair') :
                       inspectionUpdates[0].outcome === 'rescheduled' ? 'Rescheduled' :
                       inspectionUpdates[0].outcome === 'no_problems_found' ? outcomeLabel(orgProfile, 'no_problems_found', 'No Problems Found') :
                       inspectionOutcomeDisplayLabel(inspectionOutcomeRows, inspectionUpdates[0].outcome, outcomeLabel(orgProfile, inspectionUpdates[0].outcome, ''))}
                    </span>
                    <span className="text-ui-sm text-ink-muted">
                      {formatEasternDateTime(inspectionUpdates[0].created_at)}
                    </span>
                  </div>
                  {inspectionUpdates[0].closer?.full_name && (
                    <p className="text-sm text-gray-600 mb-2">
                      Updated by: {inspectionUpdates[0].closer.full_name}
                    </p>
                  )}
                  {inspectionUpdates[0].notes && (
                    <p className="text-sm text-gray-700">
                      <span className="font-medium">Notes:</span> {inspectionUpdates[0].notes}
                    </p>
                  )}
                  {inspectionUpdates[0].setter_feedback && (
                    <p className="text-sm text-brand-800 bg-brand-50 p-2 rounded mt-2">
                      <span className="font-medium">Setter Feedback:</span> {inspectionUpdates[0].setter_feedback}
                    </p>
                  )}
                </div>

                {/* History if more than one update */}
                {inspectionUpdates.length > 1 && (
                  <details className="mt-4">
                    <summary className="text-sm font-medium text-gray-700 cursor-pointer hover:text-gray-900">
                      View history ({inspectionUpdates.length - 1} previous update{inspectionUpdates.length > 2 ? 's' : ''})
                    </summary>
                    <div className="mt-3 space-y-3">
                      {inspectionUpdates.slice(1).map((update: any) => (
                        <div key={update.id} className="p-3 border rounded-lg bg-gray-50">
                          <div className="flex items-center justify-between mb-2">
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                              update.outcome === 'sale' ? 'bg-green-100 text-green-700' :
                              update.outcome === 'said_no' ? 'bg-red-100 text-red-700' :
                              update.outcome === 'not_home' ? 'bg-yellow-100 text-yellow-700' :
                              update.outcome === 'rescheduled' ? 'bg-blue-100 text-blue-700' :
                              'bg-gray-100 text-gray-700'
                            }`}>
                              {inspectionOutcomeDisplayLabel(inspectionOutcomeRows, update.outcome, outcomeLabel(orgProfile, update.outcome, ''))}
                            </span>
                            <span className="text-ui-sm text-ink-muted">
                              {formatEasternDateTime(update.created_at)}
                            </span>
                          </div>
                          {update.notes && (
                            <p className="text-sm text-gray-700">{update.notes}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            </Card>
          )}

          <Card className={card} data-fix={`lead:${lead.id}`}>
            <h2 className={`${cardTitle} mb-2`}>Details</h2>
            {lead.notes ? <p className="whitespace-pre-wrap break-words text-ui-base text-ink">{lead.notes}</p> : <p className="text-ui-base text-ink-muted">No notes on this lead yet.</p>}
            {orgProfile.features.canvassing && lead.canvass_notes ? (
              <p className="mt-2 whitespace-pre-wrap break-words text-ui-base text-ink"><span className="text-ink-muted">Canvass: </span>{lead.canvass_notes}</p>
            ) : null}
            <div className="mt-3">
              <CategoryField url={`/api/leads/${params.id}/category`} value={(lead as { category?: string | null }).category ?? null} />
            </div>
            <details id="edit-contact" className="mt-3 scroll-mt-16 border-t border-surface-line pt-1" open={missingInspectionBasics.length > 0}>
              <summary className={summary}><Pencil aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />Edit contact and notes</summary>
              <div className="pt-2">
          <form action={updateLeadInfo}>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-ui-sm font-medium text-ink">{t(orgProfile, 'leadName')}</label>
                <input
                  type="text"
                  name="homeowner_name"
                  defaultValue={lead.homeowner_name || ''}
                  placeholder="Enter name"
                  className="mt-1 w-full min-h-tap rounded-ui border border-gray-400 px-3 py-2 text-base text-ink"
                />
              </div>
              <div>
                <label className="text-ui-sm font-medium text-ink">Phone</label>
                <input
                  type="tel"
                  name="phone"
                  defaultValue={lead.phone || ''}
                  placeholder="Enter phone"
                  className="mt-1 w-full min-h-tap rounded-ui border border-gray-400 px-3 py-2 text-base text-ink"
                />
              </div>
              <div>
                <label className="text-ui-sm font-medium text-ink">Email</label>
                <input
                  type="email"
                  name="email"
                  defaultValue={lead.email || ''}
                  placeholder="Enter email"
                  className="mt-1 w-full min-h-tap rounded-ui border border-gray-400 px-3 py-2 text-base text-ink"
                />
              </div>
              <div>
                <label className="text-ui-sm font-medium text-ink">Address</label>
                <AddressAutocompleteInForm
                  type="text"
                  name="address_text"
                  autoComplete="street-address"
                  defaultValue={lead.address_text || ''}
                  placeholder="Enter address"
                  className="mt-1 w-full min-h-tap rounded-ui border border-gray-400 px-3 py-2 text-base text-ink"
                />
              </div>
              <div className="md:col-span-2">
                <label className="text-ui-sm font-medium text-ink">Notes</label>
                <textarea
                  name="notes"
                  defaultValue={lead.notes || ''}
                  placeholder="Add notes about this lead..."
                  rows={3}
                  className="mt-1 w-full min-h-tap rounded-ui border border-gray-400 px-3 py-2 text-base text-ink"
                />
              </div>
              <div className="md:col-span-2">
                <button
                  type="submit"
                  className={buttonVariants({ variant: 'secondary', className: 'w-full sm:w-auto' })}
                >
                  Save Changes
                </button>
              </div>
            </div>
          </form>

              </div>
            </details>
            <details className="mt-2 border-t border-surface-line pt-1">
              <summary className={summary}><SlidersHorizontal aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />{`Status, source and people`}</summary>
              <div className="pt-2">
          <form
            action={updateLead}
            className="space-y-6"
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <div>
                <label className="text-ui-sm font-medium text-ink">Source</label>
                {/* Baseline for reconcileStaleFormField — see effectiveSource. */}
                <input type="hidden" name="source_baseline" value={lead.source ?? ''} />
                <select
                  name="source"
                  defaultValue={lead.source ?? ''}
                  className="mt-2 w-full min-h-tap rounded-ui border border-gray-400 px-3 py-2 text-base text-ink"
                >
                  <option value="">Select source</option>
                  {leadSources.map((source) => (
                    <option key={source} value={source}>
                      {leadSourceLabel(source)}
                    </option>
                  ))}
                </select>
              </div>
              {orgProfile.features.canvassing ? (
              <div>
                <label className="text-ui-sm font-medium text-ink">Canvass disposition</label>
                <select
                  name="canvass_disposition"
                  defaultValue={lead.canvass_disposition || ''}
                  className="mt-2 w-full min-h-tap rounded-ui border border-gray-400 px-3 py-2 text-base text-ink"
                >
                  <option value="">Select disposition</option>
                  {canvassDispositions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>
              ) : (
                <input type="hidden" name="canvass_disposition" value={lead.canvass_disposition || ''} />
              )}
              <div>
                <label className="text-ui-sm font-medium text-ink">Status</label>
                <select
                  name="status"
                  defaultValue={lead.status}
                  className="mt-2 w-full min-h-tap rounded-ui border border-gray-400 px-3 py-2 text-base text-ink"
                >
                  {leadStatuses.map((status) => (
                    <option key={status} value={status}>
                      {status === 'inspection' ? t(orgProfile, 'inspection').toLowerCase() : status.replace('_', ' ')}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="rounded-lg border border-gray-200 bg-gray-50 p-4">
              <div className="mb-4">
                <h3 className="text-sm font-semibold text-gray-900">Manual scheduling fallback</h3>
                <p className="mt-1 text-ui-sm text-ink-muted">
                  Manager-only path for correcting an appointment. It does not run team round-robin availability.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {orgProfile.features.canvassing ? (
                <div>
                  <label className="text-ui-sm font-medium text-ink">
                    Setter {!canEditLeadAttribution && <span className="text-gray-600 font-normal">(ask a manager to change)</span>}
                  </label>
                  {/* Baseline for the stale-form guard in updateLead — see effectiveSetterId. */}
                  <input type="hidden" name="owner_user_id_baseline" value={lead.owner_user_id || ''} />
                  <select
                    name="owner_user_id"
                    defaultValue={lead.owner_user_id || ''}
                    disabled={!canEditLeadAttribution}
                    className="mt-2 w-full min-h-tap rounded-ui border border-gray-400 bg-white px-3 py-2 text-base text-ink disabled:bg-gray-200 disabled:text-gray-700"
                  >
                    <option value="">Unassigned</option>
                    {(closers || []).map((u: any) => (
                      <option key={u.id} value={u.id}>
                        {u.full_name || u.id} ({u.role})
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-ui-sm text-ink-muted">
                    Door-knock / canvass attribution.
                  </p>
                </div>
                ) : (
                  <>
                    <input type="hidden" name="owner_user_id_baseline" value={lead.owner_user_id || ''} />
                    <input type="hidden" name="owner_user_id" value={lead.owner_user_id || ''} />
                  </>
                )}
                <div>
                  <label className="text-ui-sm font-medium text-ink">{orgProfile.features.canvassing ? 'Closer' : 'Salesperson'}</label>
                  {/* Baseline for reconcileStaleFormField — see effectiveCloserId. */}
                  <input type="hidden" name="closer_user_id_baseline" value={lead.closer_user_id || ''} />
                  <select
                    name="closer_user_id"
                    defaultValue={lead.closer_user_id || ''}
                    disabled={!canEditLeadAttribution}
                    className="mt-2 w-full min-h-tap rounded-ui border border-gray-400 bg-white px-3 py-2 text-base text-ink disabled:bg-gray-200 disabled:text-gray-700"
                  >
                    <option value="">Unassigned</option>
                    {(closers || []).map((closer: any) => (
                      <option key={closer.id} value={closer.id}>
                        {closer.full_name || closer.id} ({closer.role})
                      </option>
                    ))}
                  </select>
                  {orgProfile.features.payroll && (
                    <p className="mt-1 text-ui-sm text-ink-muted">Synced to payroll as opportunity owner.</p>
                  )}
                </div>
                <div>
                  <label className="text-ui-sm font-medium text-ink">{`${t(orgProfile, 'inspection')} scheduled for (ET)`}</label>
                  <input
                    name="inspection_scheduled_for"
                    type="datetime-local"
                    defaultValue={toEasternDatetimeLocal(lead.inspection_scheduled_for)}
                    disabled={!canEditLeadAttribution}
                    className="mt-2 w-full min-h-tap rounded-ui border border-gray-400 bg-white px-3 py-2 text-base text-ink disabled:bg-gray-200 disabled:text-gray-700"
                  />
                  {!canEditLeadAttribution && (
                    <p className="mt-1 text-ui-sm text-ink-muted">
                      Use the slot picker above, or ask a manager for manual edits.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {orgProfile.features.canvassing ? (
            <div>
              <label className="text-ui-sm font-medium text-ink">Canvass notes</label>
              <textarea
                name="canvass_notes"
                defaultValue={lead.canvass_notes || ''}
                rows={3}
                className="mt-2 w-full min-h-tap rounded-ui border border-gray-400 px-3 py-2 text-base text-ink"
              />
            </div>
            ) : (
              <input type="hidden" name="canvass_notes" value={lead.canvass_notes || ''} />
            )}
            <div className="flex justify-end">
              <button
                type="submit"
                className={buttonVariants({ variant: 'secondary', className: 'w-full sm:w-auto sm:min-w-40' })}
              >
                Update lead
              </button>
            </div>
          </form>
              </div>
            </details>
          </Card>

          <div className="empty:hidden">
            <LeadReferralInfo
              leadId={params.id}
              leadName={lead.homeowner_name}
              leadPhone={lead.phone}
              leadEmail={lead.email}
              leadAddress={lead.address_text}
              orgId={profile.org_id}
              source={lead.source}
            />
          </div>

          {/* Yard measurement: lawn & landscape companies only (renders nothing otherwise). */}
          <LeadYardMeasure profile={profile as never} leadId={params.id} />
          <RecordGutters profile={profile as never} leadId={params.id} className="rounded-card border border-surface-line bg-surface p-4 shadow-card sm:p-5" />
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card className={card}>
            <h2 className={`${cardTitle} mb-2`}>Notes and activity</h2>
            {activities && activities.length > 0 ? (
              <ul className="divide-y divide-surface-line">
                {activities.map((activity: any) => (
                  <li key={activity.id} className="py-2">
                    <p className="text-ui-sm text-ink-muted">
                      <span className="font-semibold text-ink">{activity.users?.full_name || 'Unknown'}</span>
                      {' · '}
                      <span className="capitalize">{activity.type.replace('_', ' ')}</span>
                      {' · '}
                      {formatEasternDate(activity.created_at)}
                    </p>
                    <p className="whitespace-pre-wrap break-words text-ui-base text-ink">{activity.body}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ui-base text-ink-muted">Nothing logged yet.</p>
            )}
          </Card>

          <Card className={card}>
            <h2 className={`${cardTitle} mb-2`}>Files and photos</h2>
            {files && files.length > 0 ? (
              <ul className="divide-y divide-surface-line">
                {files.map((file: any) => (
                  <li key={file.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0 break-all text-ui-base text-ink">{file.file_name}</span>
                    <span className="shrink-0 text-ui-sm capitalize text-ink-muted">{file.tag}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ui-base text-ink-muted">No files yet.</p>
            )}
          </Card>

          {lead.lat && lead.lng && (
            <Card className={card}>
              <h2 className={`${cardTitle} mb-2`}>Location</h2>
              <LocationMap lat={lead.lat} lng={lead.lng} address={lead.address_text} />
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}
