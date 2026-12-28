/**
 * Close visits: one answer per visit, and booking the next one (server only). The answer lives on `close_appointments`, never on the
 * deal's inspection answer. Used by the close cards, "Reschedule" on a close visit, and the scheduler (`/api/inspections/schedule-close`).
 */
import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { closeOutcomeNeedsVisit, type CloseOutcomeConfigRow } from '@/lib/close-outcomes'
import { isCloserScoped } from '@/lib/deal-scope'
import { DEFAULT_INSIDE_SALES_HANDOFF_DELAY_DAYS, isMovingToCloseOutcomeId } from '@/lib/inspection-outcomes'
import { REP_WORKING_HANDOFF_PIPELINE_PREFIX } from '@/lib/inside-sales-follow-up'
import { canViewOrgWideScheduledAppointments, resolveCanReassignAppointment } from '@/lib/permissions'
import { userHasSchedulingCreate } from '@/lib/scheduling-create-permission'
import { orgDb } from '@/lib/supabase/org-db'

const sameTime = (a: unknown, b: unknown) => Date.parse(String(a)) === Date.parse(String(b))
const LIVE = ['scheduled', 'confirmed']

type Answer = { outcome: string; notes: string | null; submittedBy: string; at: string }

/**
 * Save the answer of ONE close visit. A visit with no row yet gets one whose id IS the visit's id, so a double tap can only ever make
 * one row (the second insert is refused and becomes an update). `repeat` = the same answer was already in: skip the one-time messages.
 */
export async function saveCloseAnswer(
  admin: SupabaseClient,
  args: Answer & { orgId: string; opportunityId: string; closeId?: string | null; visit: { id: string; scheduled_for: string } | null }
): Promise<{ id: string; repeat: boolean } | { error: string; status: number }> {
  const db = orgDb(admin, args.orgId)
  const { visit } = args
  const find = async () => {
    const q = db.from('close_appointments').select('id, outcome, notes, outcome_submitted_at, scheduled_for').eq('opportunity_id', args.opportunityId)
    const { data, error } = await (args.closeId ? q.eq('id', args.closeId) : q.eq('scheduled_appointment_id', visit?.id ?? '')).order('created_at', { ascending: true }).limit(1)
    if (error) throw new Error(error.message)
    return (data ?? [])[0] as { id: string; outcome: string | null; notes: string | null; outcome_submitted_at: string | null; scheduled_for: string } | undefined
  }
  let row = await find()
  if (args.closeId && !row) return { error: 'Close appointment not found', status: 404 }

  // The row records which calendar time the outcome is for, so a later move asks for a new one (lib/data-health.ts).
  const patch = { outcome: args.outcome, notes: args.notes, submitted_by: args.submittedBy, outcome_submitted_at: args.at, ...(visit ? { scheduled_for: visit.scheduled_for } : {}) }
  if (!row && visit) {
    const { error } = await db.from('close_appointments').insert({ id: visit.id, org_id: args.orgId, opportunity_id: args.opportunityId, scheduled_appointment_id: visit.id, ...patch, scheduled_for: visit.scheduled_for })
    if (!error) return { id: visit.id, repeat: false }
    if (error.code !== '23505') return { error: error.message, status: 500 }
    row = await find()
  }
  const { data: updated, error } = await db.from('close_appointments').update(patch).eq('id', row?.id ?? '').select('id')
  if (error || !updated?.length) return { error: error?.message ?? 'Failed to save', status: 500 }
  const repeat = !!row?.outcome_submitted_at && row.outcome === args.outcome && (row.notes ?? null) === args.notes && (!visit || sameTime(row.scheduled_for, visit.scheduled_for))
  return { id: row!.id, repeat }
}

/**
 * Who may book a deal's next visit: whoever ran, set or sells it (a closer only ever reaches their own), and the people who book visits
 * anyway (Create Appointments, reassigning, the company calendar). Everyone else is told to ask the office; their answer is saved first.
 */
export async function mayBookNextVisit(
  admin: SupabaseClient,
  profile: { id: string; role?: string | null; custom_role_id?: string | null; is_super_admin?: boolean | null },
  people: ReadonlyArray<string | null | undefined>
): Promise<boolean> {
  if (profile.is_super_admin || people.includes(profile.id) || isCloserScoped(profile) || canViewOrgWideScheduledAppointments(profile)) return true
  const who = { role: profile.role || 'rep', custom_role_id: profile.custom_role_id ?? null }
  return (await userHasSchedulingCreate(admin, profile.id, who)) || (await resolveCanReassignAppointment(admin, who))
}

/** The same visit booked from the same visit for the same time is one booking, whatever is tapped twice. */
function claimIdFor(from: string, scheduledForIso: string): string {
  const h = createHash('sha256').update(`close-visit:${from}:${new Date(scheduledForIso).toISOString()}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}
const CLAIM_STALE_MS = 2 * 60_000

type Booking = { orgId: string; opportunityId: string; /** The visit it is booked from, else null (from the deal). */ fromVisitId: string | null; scheduledForIso: string }

/**
 * Take the booking before any calendar is touched: the new visit's `close_appointments` row, with an id worked out from the visit and
 * the time, so of two taps at once only one goes on. `booked` = it is already on the calendar; `busy` = the other tap is still at it;
 * `none` = no row could be made (booking goes on, as before).
 */
export async function claimCloseVisit(admin: SupabaseClient, b: Booking): Promise<{ kind: 'claimed'; id: string } | { kind: 'booked'; visitId: string } | { kind: 'busy' } | { kind: 'none' }> {
  const db = orgDb(admin, b.orgId)
  const booked = async () => {
    const { data } = await db.from('scheduled_appointments').select('id, scheduled_for').eq('opportunity_id', b.opportunityId).eq('appointment_type', 'close').in('status', LIVE)
    return ((data ?? []) as Array<{ id: string; scheduled_for: string }>).find((v) => sameTime(v.scheduled_for, b.scheduledForIso))
  }
  const already = await booked()
  if (already) return { kind: 'booked', visitId: already.id }

  const id = claimIdFor(b.fromVisitId ?? b.opportunityId, b.scheduledForIso)
  const now = new Date().toISOString()
  const { error } = await db.from('close_appointments').insert({ id, org_id: b.orgId, opportunity_id: b.opportunityId, source_inspection_appointment_id: b.fromVisitId, scheduled_for: b.scheduledForIso, created_at: now })
  if (!error) return { kind: 'claimed', id }
  if (error.code !== '23505') {
    console.error('close visit claim (non-fatal):', error)
    return { kind: 'none' }
  }
  const { data: held } = await db.from('close_appointments').select('scheduled_appointment_id').eq('id', id).maybeSingle()
  if ((held as { scheduled_appointment_id: string | null } | null)?.scheduled_appointment_id) {
    // Booked by the other tap just now, or an old visit since cancelled or moved (then this is a new booking).
    const late = await booked()
    return late ? { kind: 'booked', visitId: late.id } : { kind: 'none' }
  }
  // A claim nobody finished (the server died): taken over.
  const { data: taken } = await db.from('close_appointments').update({ created_at: now }).eq('id', id).is('scheduled_appointment_id', null).lt('created_at', new Date(Date.now() - CLAIM_STALE_MS).toISOString()).select('id')
  return taken?.length ? { kind: 'claimed', id } : { kind: 'busy' }
}

/** Nothing was booked: the claim goes. */
export async function dropCloseClaim(admin: SupabaseClient, orgId: string, claimId: string | null): Promise<void> {
  if (claimId) await orgDb(admin, orgId).from('close_appointments').delete().eq('id', claimId).is('scheduled_appointment_id', null)
}

/** The visit is on the calendar: its row points at it, and an answer that hands the deal to inside sales waits until after the visit. */
export async function linkCloseVisit(admin: SupabaseClient, b: Booking, claimId: string | null, visitId: string): Promise<void> {
  const db = orgDb(admin, b.orgId)
  const { error } = claimId
    ? await db.from('close_appointments').update({ scheduled_appointment_id: visitId }).eq('id', claimId)
    : await db.from('close_appointments').insert({ org_id: b.orgId, opportunity_id: b.opportunityId, scheduled_appointment_id: visitId, source_inspection_appointment_id: b.fromVisitId, scheduled_for: b.scheduledForIso })
  if (error) console.error('close_appointments link (non-fatal):', error)
  const until = new Date(Date.parse(b.scheduledForIso) + DEFAULT_INSIDE_SALES_HANDOFF_DELAY_DAYS * 86_400_000).toISOString()
  await db.from('opportunities').update({ follow_up_at: until }).eq('id', b.opportunityId).eq('pipeline_stage', REP_WORKING_HANDOFF_PIPELINE_PREFIX).lt('follow_up_at', until)
}

/**
 * The deal's last visit was answered "going back" (needs another visit / rescheduled, or Moving to Close) and nothing is booked.
 * null = nothing owed. A close visit still waiting for its answer comes first. A failed read is "nothing owed" (a hint, never a gate).
 */
export async function unbookedNextVisit(
  admin: SupabaseClient,
  args: { orgId: string; opportunityId: string; inspectionOutcome: string | null | undefined; inspectionOutcomeAt?: string | null; closeOutcomes: CloseOutcomeConfigRow[] | null | undefined; now?: Date }
): Promise<{ visitId: string | null } | null> {
  const db = orgDb(admin, args.orgId)
  const [visitsRes, answersRes] = await Promise.all([
    db.from('scheduled_appointments').select('id, appointment_type, status, scheduled_for, closer_user_id, canvasser_user_id').eq('opportunity_id', args.opportunityId).order('scheduled_for', { ascending: false }),
    db.from('close_appointments').select('scheduled_appointment_id, outcome, outcome_submitted_at').eq('opportunity_id', args.opportunityId).not('outcome_submitted_at', 'is', null).order('outcome_submitted_at', { ascending: false }).limit(1),
  ])
  if (visitsRes.error || answersRes.error) return null
  const visits = (visitsRes.data ?? []) as Array<{ id: string; appointment_type: string | null; status: string; scheduled_for: string }>
  const closes = visits.filter((v) => v.appointment_type === 'close')
  if (closes.some((v) => LIVE.includes(v.status))) return null
  const last = (answersRes.data ?? [])[0] as { scheduled_appointment_id: string | null; outcome: string | null } | undefined
  if (last) return closeOutcomeNeedsVisit(args.closeOutcomes, last.outcome) ? { visitId: last.scheduled_appointment_id } : null
  if (!isMovingToCloseOutcomeId(args.inspectionOutcome)) return null
  // A close visit that had no deal is answered on the visit cards, so "Moving to close" said after it is the newest answer.
  const saidAt = Date.parse(args.inspectionOutcomeAt ?? '')
  if (closes.length > 0) return closes.every((v) => saidAt > Date.parse(v.scheduled_for)) ? { visitId: closes[0].id } : null
  return { visitId: visits.find((v) => !v.appointment_type || v.appointment_type === 'inspection')?.id ?? null }
}
