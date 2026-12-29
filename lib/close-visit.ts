/**
 * Close visits: one answer per visit, and booking the next one (server only). The answer lives on `close_appointments`, never on the
 * deal's inspection answer. Used by the close cards, "Reschedule" on a close visit, and the scheduler (`/api/inspections/schedule-close`).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { closeOutcomeNeedsVisit, getCloseOutcomeAction, type ClosedDealFacts, type CloseOutcomeConfigRow } from '@/lib/close-outcomes'
import { isCloserScoped } from '@/lib/deal-scope'
import { derivedUuid } from '@/lib/derived-uuid'
import { DEFAULT_INSIDE_SALES_HANDOFF_DELAY_DAYS, isMovingToCloseOutcomeId } from '@/lib/inspection-outcomes'
import { isActiveInsideSalesQueueStage, REP_WORKING_HANDOFF_PIPELINE_PREFIX } from '@/lib/inside-sales-follow-up'
import { canViewOrgWideScheduledAppointments, resolveCanReassignAppointment } from '@/lib/permissions'
import { userHasSchedulingCreate } from '@/lib/scheduling-create-permission'
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

const sameTime = (a: unknown, b: unknown) => Date.parse(String(a)) === Date.parse(String(b))
const LIVE = ['scheduled', 'confirmed']

type Answer = { outcome: string; notes: string | null; submittedBy: string; at: string }

type AnswerRow = { id: string; outcome: string | null; notes: string | null; outcome_submitted_at: string | null; scheduled_for: string; submitted_by: string | null }

/**
 * Save the answer of ONE close visit. A visit with no row yet gets one whose id IS the visit's id, so a double tap can only ever make
 * one row (the second insert is refused). The same answer sent again changes nothing and gives back the time it was first said
 * (`answeredAt`, the key of its one-time messages). A changed answer first puts the old one aside on its own row: sit pay reads every
 * answer ever given, by its own time, so correcting one never moves or drops pay. The newest answer of a visit is the one that counts.
 */
export async function saveCloseAnswer(
  admin: SupabaseClient,
  args: Answer & { orgId: string; opportunityId: string; closeId?: string | null; visit: { id: string; scheduled_for: string } | null }
): Promise<{ id: string; answeredAt: string } | { error: string; status: number }> {
  const db = orgDb(admin, args.orgId)
  const { visit } = args
  // The row records which calendar time the outcome is for, so a later move asks for a new one (lib/data-health.ts).
  const patch = { outcome: args.outcome, notes: args.notes, submitted_by: args.submittedBy, outcome_submitted_at: args.at, ...(visit ? { scheduled_for: visit.scheduled_for } : {}) }
  for (let attempt = 0; attempt < 4; attempt++) {
    const q = db.from('close_appointments').select('id, outcome, notes, outcome_submitted_at, scheduled_for, submitted_by').eq('opportunity_id', args.opportunityId)
    const { data, error: readError } = await (args.closeId ? q.eq('id', args.closeId) : q.eq('scheduled_appointment_id', visit?.id ?? '')).order('outcome_submitted_at', { ascending: false }).limit(1)
    if (readError) return { error: readError.message, status: 500 }
    const row = (data ?? [])[0] as AnswerRow | undefined
    if (!row) {
      if (args.closeId || !visit) return { error: 'Close appointment not found', status: 404 }
      const { error } = await db.from('close_appointments').insert({ id: visit.id, org_id: args.orgId, opportunity_id: args.opportunityId, scheduled_appointment_id: visit.id, ...patch, scheduled_for: visit.scheduled_for })
      if (!error) return { id: visit.id, answeredAt: args.at }
      if (error.code !== '23505') return { error: error.message, status: 500 }
      continue
    }
    const saidAt = row.outcome_submitted_at
    if (saidAt && row.outcome === args.outcome && (row.notes ?? null) === args.notes && (!visit || sameTime(row.scheduled_for, visit.scheduled_for))) return { id: row.id, answeredAt: new Date(saidAt).toISOString() }
    if (saidAt && row.outcome) {
      const at = new Date(saidAt).toISOString()
      const { error } = await db.from('close_appointments').insert({ id: derivedUuid(`close-answer-was:${row.id}:${at}`), org_id: args.orgId, opportunity_id: args.opportunityId, scheduled_appointment_id: visit?.id ?? null, scheduled_for: row.scheduled_for, outcome: row.outcome, notes: row.notes, submitted_by: row.submitted_by, outcome_submitted_at: saidAt, created_at: at })
      if (error && error.code !== '23505') return { error: error.message, status: 500 }
    }
    // Only over what was read: of two taps at once the second looks again and finds the first one's answer.
    const write = db.from('close_appointments').update(patch).eq('id', row.id)
    const { data: updated, error } = await (saidAt ? write.eq('outcome_submitted_at', saidAt) : write.is('outcome_submitted_at', null)).select('id')
    if (error) return { error: error.message, status: 500 }
    if (updated?.length) return { id: row.id, answeredAt: args.at }
  }
  return { error: 'Could not save the answer. Try again.', status: 409 }
}

/** The deal closes in the same request as the answer: further apart than this, someone else closed it. */
const SAME_ACT_MS = 10 * 60_000

/** Why the deal is where it is, for `dealStatusAfterCloseAnswer`. Read after the answer is saved (the earlier ones are then set aside). Throws on a failed read. */
export async function closedDealFacts(
  admin: SupabaseClient,
  args: { orgId: string; opportunityId: string; status: string | null; signed: boolean; answerId: string; visit: { id: string; scheduled_for: string } | null; closeOutcomes: CloseOutcomeConfigRow[] | null | undefined }
): Promise<ClosedDealFacts> {
  const closed = args.status === 'won' ? 'won' : args.status === 'lost' ? 'lost' : null
  if (args.signed || !closed) return { signed: args.signed, approved: false, jobCancelled: false, byThisVisit: false, visitAfterClose: false }
  const db = orgDb(admin, args.orgId)
  const [quotes, projects, earlier, stamp] = await Promise.all([
    db.from('proposals').select('id').eq('opportunity_id', args.opportunityId).eq('status', 'accepted').limit(1),
    db.from('projects').select('id').eq('opportunity_id', args.opportunityId),
    args.visit ? db.from('close_appointments').select('outcome, outcome_submitted_at').eq('scheduled_appointment_id', args.visit.id).not('outcome_submitted_at', 'is', null).neq('id', args.answerId) : { data: [], error: null },
    db.from('opportunities').select('closed_at').eq('id', args.opportunityId).maybeSingle(),
  ])
  const failed = quotes.error ?? projects.error ?? earlier.error ?? (stamp.error && !isMissingColumn(stamp.error, 'closed_at') ? stamp.error : null)
  if (failed) throw new Error(failed.message)
  const projectIds = ((projects.data ?? []) as Array<{ id: string }>).map((p) => p.id)
  const jobs = projectIds.length ? await db.from('production_jobs').select('id').in('project_id', projectIds).eq('status', CANCELLED_JOB_STATUS).limit(1) : { data: [], error: null }
  if (jobs.error) throw new Error(jobs.error.message)
  const closedAt = Date.parse((stamp.data as { closed_at?: string | null } | null)?.closed_at ?? '')
  return {
    signed: false,
    approved: !!quotes.data?.length,
    jobCancelled: !!jobs.data?.length,
    // No date on the deal (closed before dates were kept): the visit's own answer is what is known.
    byThisVisit: ((earlier.data ?? []) as Array<{ outcome: string; outcome_submitted_at: string }>).some((a) => getCloseOutcomeAction(args.closeOutcomes, a.outcome) === closed && !(Math.abs(closedAt - Date.parse(a.outcome_submitted_at)) > SAME_ACT_MS)),
    visitAfterClose: !!args.visit && Date.parse(args.visit.scheduled_for) > closedAt,
  }
}

type People = { closer_user_id?: string | null; canvasser_user_id?: string | null; owner_user_id?: string | null; setter_user_id?: string | null } | null | undefined
/** Everyone on a visit, its deal and its lead: the ONE list the scheduler's screen and its booking route both ask `mayBookNextVisit` about. */
export const nextVisitPeople = (on: { visit: People; deal: People; lead: People }): Array<string | null | undefined> => [on.visit, on.deal, on.lead].flatMap((p) => [p?.closer_user_id, p?.canvasser_user_id, p?.owner_user_id, p?.setter_user_id])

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
const claimIdFor = (from: string, scheduledForIso: string) => derivedUuid(`close-visit:${from}:${new Date(scheduledForIso).toISOString()}`)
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
  const { data: taken } = await db.from('close_appointments').update({ created_at: now }).eq('id', id).is('scheduled_appointment_id', null).is('outcome_submitted_at', null).lt('created_at', new Date(Date.now() - CLAIM_STALE_MS).toISOString()).select('id')
  return taken?.length ? { kind: 'claimed', id } : { kind: 'busy' }
}

/** Nothing was booked: the claim goes. */
export async function dropCloseClaim(admin: SupabaseClient, orgId: string, claimId: string | null): Promise<void> {
  if (claimId) await orgDb(admin, orgId).from('close_appointments').delete().eq('id', claimId).is('scheduled_appointment_id', null).is('outcome_submitted_at', null)
}

/** The visit is on the calendar: its row points at it, and an answer that hands the deal to inside sales waits until after the visit. */
export async function linkCloseVisit(admin: SupabaseClient, b: Booking, claimId: string | null, visitId: string): Promise<void> {
  const db = orgDb(admin, b.orgId)
  const { error } = claimId
    ? await db.from('close_appointments').update({ scheduled_appointment_id: visitId }).eq('id', claimId)
    : await db.from('close_appointments').insert({ org_id: b.orgId, opportunity_id: b.opportunityId, scheduled_appointment_id: visitId, source_inspection_appointment_id: b.fromVisitId, scheduled_for: b.scheduledForIso })
  if (error) console.error('close_appointments link (non-fatal):', error)
  await holdInsideSales(admin, b.orgId, b.opportunityId)
}

/** Close visits still to come on these deals: the latest time of each. Throws on a failed read. */
export async function comingCloseVisits(admin: SupabaseClient, orgId: string, dealIds: readonly string[]): Promise<Map<string, string>> {
  const now = new Date().toISOString()
  const rows = await selectIn<{ opportunity_id: string; scheduled_for: string }>(dealIds, (ids, from, to) =>
    orgDb(admin, orgId).from('scheduled_appointments').select('opportunity_id, scheduled_for').in('opportunity_id', ids).eq('appointment_type', 'close').in('status', LIVE).gt('scheduled_for', now).order('scheduled_for').order('id').range(from, to)
  )
  return new Map(rows.map((r) => [r.opportunity_id, r.scheduled_for]))
}

/**
 * Inside sales does not call while a close visit is booked: whatever queue the deal waits in (also after the nightly job put it there), its
 * follow-up moves to 2 days after the visit. Only ever later, never earlier.
 */
export async function holdInsideSales(admin: SupabaseClient, orgId: string, opportunityId: string): Promise<void> {
  try {
    const at = (await comingCloseVisits(admin, orgId, [opportunityId])).get(opportunityId)
    if (!at) return
    const db = orgDb(admin, orgId)
    const { data } = await db.from('opportunities').select('pipeline_stage, follow_up_at').eq('id', opportunityId).maybeSingle()
    const deal = data as { pipeline_stage: string | null; follow_up_at: string | null } | null
    const until = Date.parse(at) + DEFAULT_INSIDE_SALES_HANDOFF_DELAY_DAYS * 86_400_000
    if (!deal || !(deal.pipeline_stage === REP_WORKING_HANDOFF_PIPELINE_PREFIX || isActiveInsideSalesQueueStage(deal.pipeline_stage))) return
    if (deal.follow_up_at && Date.parse(deal.follow_up_at) >= until) return
    const { error } = await db.from('opportunities').update({ follow_up_at: new Date(until).toISOString() }).eq('id', opportunityId)
    if (error) throw new Error(error.message)
  } catch (e) {
    console.error('Inside sales not held for the booked visit:', e instanceof Error ? e.message : e)
  }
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
