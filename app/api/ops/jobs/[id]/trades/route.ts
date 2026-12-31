import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { tryOrgAppUrl } from '@/lib/company-links'
import { resolveOpsAccess } from '@/lib/ops-access'
import { removeInstallFromCalendar } from '@/lib/install-calendar'
import { loadTradeWithJob } from '@/lib/job-trade-calendar'
import { cleanOverrideReason, missingAfterPhotoWords } from '@/lib/after-photos'
import { jobIsOnLot, loadAfterPhotoRules } from '@/lib/after-photos-db'
import { loadJobPhotoRule } from '@/lib/job-photos-db'
import { missingRequiredPhotoTags } from '@/lib/final-photo-tags'
import { JOB_TRADE_COLUMNS, crewLinkUrl, installDaysOrDefault, type JobTradeRow } from '@/lib/job-trades'
import { activeTrades, isAddableTrade, loadOrgTrades, sortTrades, tradeLabel, tradeOptions } from '@/lib/org-trades'
import { loadBeforeYou } from '@/lib/before-you-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadJobRollCounts, loadWorkOrderRollCounts } from '@/lib/work-order-moves-db'
import { loadCrewDaySettings } from '@/lib/crew-day-db'
import { canRollTrade, daysLeftOptions, jobAllowsAutoRoll, needsDaysLeft, rollTargetDay, tradeLastDay } from '@/lib/work-order-rolls'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { ymdInZone } from '@/lib/service-plans'
import { recordJobChanges } from '@/lib/job-changes'
import { jobChecklistLock } from '@/lib/job-checklist-db'
import { addManualTrade, ensureJobTrades, syncJobScheduleFromTrades } from '@/lib/job-trades-db'

type AuthCtx = { authUser: { id: string }; profile: { id: string; org_id: string; role: string; custom_role_id?: string | null } }

async function authorize(): Promise<AuthCtx | null> {
  try {
    const ctx = await requireAuthApi()
    return { authUser: ctx.authUser, profile: ctx.profile as AuthCtx['profile'] }
  } catch {
    return null
  }
}

/**
 * GET /api/ops/jobs/[id]/trades
 *
 * The job's crews, one row per trade, with the sub, schedule, completion state,
 * how many of the 4 required photos are in, and the crew photo link. Creates
 * the job's automatic trades first (idempotent — see `ensureJobTrades`).
 */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const ctx = await authorize()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createServiceClient()
  if (await jobHiddenFrom(admin, ctx.profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const { canJobBoard, canEditJobs } = await resolveOpsAccess(admin, ctx.authUser.id, ctx.profile)
  if (!canJobBoard) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const orgId = ctx.profile.org_id
  // Property tools (developments and lots): the crews list also says what the crews ahead of each one have done.
  const propertyTools = await isOrgFeatureOn(orgId, 'projectTools')
  const { data: jobRow } = await admin
    .from('production_jobs')
    .select(propertyTools ? 'id, status, cancelled_at, property_id' : 'id, status, cancelled_at')
    .eq('id', params.id)
    .eq('org_id', orgId)
    .maybeSingle()
  const job = jobRow as { id: string; status: string | null; cancelled_at: string | null; property_id?: string | null } | null
  if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 })

  // Adoption copies the job's own sub/date onto its primary trade, so the
  // job-level columns already agree — no status write on a read.
  await ensureJobTrades(admin, orgId, [job.id])

  const { data: tradesData, error } = await admin
    .from('work_orders')
    .select(JOB_TRADE_COLUMNS)
    .eq('org_id', orgId)
    .eq('job_id', job.id)
    .not('trade', 'is', null)
    .neq('status', 'cancelled')
  if (error) {
    console.error('[job trades GET]', error)
    return NextResponse.json({ error: 'Failed to load trades' }, { status: 500 })
  }
  const orgTrades = await loadOrgTrades(admin, orgId)
  const trades = sortTrades((tradesData || []) as JobTradeRow[], orgTrades)

  const subIds = Array.from(new Set(trades.map((t) => t.assigned_sub_id).filter(Boolean))) as string[]
  const tradeIds = trades.map((t) => t.id)
  const [{ data: subs }, { data: photos }] = await Promise.all([
    subIds.length
      ? admin
          .from('sub_contractors')
          .select('id, company_name, phone, scheduling_email')
          .eq('org_id', orgId)
          .in('id', subIds)
      : Promise.resolve({ data: [] }),
    tradeIds.length
      ? admin
          .from('photos')
          .select('work_order_id, photo_tag')
          .eq('org_id', orgId)
          .eq('job_id', job.id)
          .in('work_order_id', tradeIds)
          .is('deleted_at', null)
      : Promise.resolve({ data: [] }),
  ])
  const subById = new Map(
    ((subs || []) as { id: string; company_name: string; phone: string | null; scheduling_email: string | null }[]).map(
      (s) => [s.id, s]
    )
  )
  const tagsByTrade = new Map<string, string[]>()
  for (const p of (photos || []) as { work_order_id: string; photo_tag: string | null }[]) {
    const list = tagsByTrade.get(p.work_order_id) ?? []
    if (p.photo_tag) list.push(p.photo_tag)
    tagsByTrade.set(p.work_order_id, list)
  }

  const before = propertyTools ? await loadBeforeYou(admin, orgId, trades.map((t) => ({ id: t.id, job_id: job.id, property_id: job.property_id ?? null, trade: t.trade }))).catch(() => new Map()) : null

  // Crew links open on this company's own address (lib/company-links). They are extra on this list: a missing app
  // address leaves them out (logged) instead of failing the Crews tab.
  const appUrl = ((tradesData ?? []) as { crew_link_token?: string | null }[]).some((t) => t.crew_link_token)
    ? await tryOrgAppUrl(orgId, 'crews list: crew photo links')
    : null
  // "Not ready — roll" and the "Rolled N×" count are for companies that run service plans; others see this card unchanged.
  const rollEnabled = await isOrgFeatureOn(orgId, 'servicePlans')
  const todayYmd = rollEnabled ? ymdInZone(new Date(), await loadOrgTimeZone(admin, orgId)) : ''
  const rolls = rollEnabled ? await loadWorkOrderRollCounts(admin, orgId, tradeIds) : new Map<string, number>()
  // "Rolled N×" for the whole job: every crew it has had, a removed one included.
  const late = await isOrgFeatureOn(orgId, 'lateRolls')
  const jobRolls = late ? ((await loadJobRollCounts(admin, orgId, [job.id])).get(job.id) ?? 0) : 0
  /** What the screens need to offer Roll on one crew. `passed` = its last day passed, it is not done, and the job is open. */
  const holidays = late ? (await loadCrewDaySettings(admin, orgId)).holidays : null
  const rollFacts = (t: JobTradeRow) => {
    // Without the company's `lateRolls` switch: exactly the one flag, and no late crew of more than one day.
    if (!late) return { can_roll: rollEnabled && canRollTrade(t, todayYmd) && !needsDaysLeft(t, todayYmd) }
    const passed = !!t.scheduled_date && t.status !== 'completed' && jobAllowsAutoRoll(job) && tradeLastDay({ scheduled_date: t.scheduled_date, install_days: t.install_days }) < todayYmd
    const long = needsDaysLeft(t, todayYmd)
    // A crew with nobody on it has nothing to roll: the office books one first.
    const can = canEditJobs && !!t.assigned_sub_id && canRollTrade(t, todayYmd) && (!long || passed)
    return {
      can_roll: can,
      roll_late: passed,
      ...(can ? { roll_to: rollTargetDay(t.scheduled_date as string, todayYmd, holidays), roll_days: long ? daysLeftOptions(t.install_days) : null } : {}),
    }
  }
  const needsPhotos = await loadJobPhotoRule(admin, orgId, [job.id])
  return NextResponse.json({
    canEdit: canEditJobs,
    rollEnabled,
    /** Only with `lateRolls`: the job's count, and the company's today (the Change window asks why a late crew is moving). */
    ...(late ? { job_rolls: jobRolls, roll_today: todayYmd } : {}),
    /** The company's trades (labels for every row; active ones are what "+ Add trade" offers). */
    orgTrades: tradeOptions(orgTrades),
    trades: trades.map((t) => {
      const tags = tagsByTrade.get(t.id) ?? []
      const photosRequired = needsPhotos(t.trade, job.id)
      const sub = t.assigned_sub_id ? subById.get(t.assigned_sub_id) ?? null : null
      return {
        id: t.id,
        work_order_number: t.work_order_number,
        trade: t.trade,
        trade_source: t.trade_source,
        status: t.status,
        scheduled_date: t.scheduled_date,
        scheduled_time_start: t.scheduled_time_start,
        install_days: t.scheduled_date ? installDaysOrDefault(t.install_days) : null,
        completed_at: t.completed_at,
        ...(before ? { before_you: before.get(t.id) ?? [] } : {}),
        sub: sub
          ? { id: sub.id, company_name: sub.company_name, phone: sub.phone, has_scheduling_email: Boolean(sub.scheduling_email) }
          : null,
        calendar_sync_error: t.install_sync_failed_at ? t.install_sync_error : null,
        has_calendar_event: Boolean(t.install_google_event_id),
        photos_required: photosRequired,
        missing_photo_tags: photosRequired ? missingRequiredPhotoTags(tags) : [],
        photo_count: tags.length,
        crew_link_url: t.crew_link_token && appUrl ? crewLinkUrl(t.crew_link_token, appUrl) : null,
        roll_count: rolls.get(t.id) ?? 0,
        ...rollFacts(t),
      }
    }),
  })
}

/** POST /api/ops/jobs/[id]/trades — body: { trade } — add a trade by hand. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const ctx = await authorize()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createServiceClient()
  if (await jobHiddenFrom(admin, ctx.profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const { canEditJobs } = await resolveOpsAccess(admin, ctx.authUser.id, ctx.profile)
  if (!canEditJobs) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = (await request.json().catch(() => null)) as { trade?: unknown } | null
  const trade = body?.trade
  const orgTrades = await loadOrgTrades(admin, ctx.profile.org_id)
  if (!isAddableTrade(trade, orgTrades)) {
    return NextResponse.json(
      { error: `trade must be one of: ${activeTrades(orgTrades).map((t) => t.slug).join(', ')}` },
      { status: 400 }
    )
  }

  const result = await addManualTrade(admin, ctx.profile.org_id, params.id, trade, ctx.profile.id)
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ trade: result.trade })
}

/**
 * PATCH /api/ops/jobs/[id]/trades
 * body: { workOrderId, action: 'complete' | 'reopen' | 'remove', override? }
 *
 * - complete: the crew's portion is done. Where the company requires job photos (or the job is on a lot that does),
 *   needs the 4 required photos for THIS trade unless `override: true` (ops vouches for it). Never completes the JOB —
 *   that stays a manual step because 'complete' starts payroll.
 * - reopen: undo a completion.
 * - remove: take the trade off the job — cancels its invite and link. Kept as a
 *   cancelled row so an automatic trade isn't re-created on the next load.
 */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const ctx = await authorize()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createServiceClient()
  if (await jobHiddenFrom(admin, ctx.profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const { canEditJobs } = await resolveOpsAccess(admin, ctx.authUser.id, ctx.profile)
  if (!canEditJobs) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = (await request.json().catch(() => null)) as
    | { workOrderId?: unknown; action?: unknown; override?: unknown; reason?: unknown; checklistOverride?: unknown }
    | null
  if (typeof body?.workOrderId !== 'string' || !body.workOrderId) {
    return NextResponse.json({ error: 'workOrderId is required' }, { status: 400 })
  }
  const action = body.action
  if (action !== 'complete' && action !== 'reopen' && action !== 'remove') {
    return NextResponse.json({ error: 'action must be complete, reopen or remove' }, { status: 400 })
  }

  const orgId = ctx.profile.org_id
  const loaded = await loadTradeWithJob(admin, orgId, body.workOrderId)
  if (!loaded || loaded.job.id !== params.id) {
    return NextResponse.json({ error: 'Trade not found' }, { status: 404 })
  }
  const { trade, job } = loaded
  if (trade.status === 'cancelled') {
    return NextResponse.json({ error: 'This trade was removed' }, { status: 400 })
  }

  let update: Record<string, unknown>
  let calendarWarning: string | null = null
  let overrideNote: { missing: string; reason: string } | null = null
  let checklistNote: string | null = null

  if (action === 'complete') {
    if (trade.status === 'completed') return NextResponse.json({ ok: true })
    {
      const { data: photos } = await admin
        .from('photos')
        .select('photo_tag')
        .eq('org_id', orgId)
        .eq('job_id', job.id)
        .eq('work_order_id', trade.id)
        .is('deleted_at', null)
      const missing = missingRequiredPhotoTags(((photos || []) as { photo_tag: string | null }[]).map((p) => p.photo_tag))
      // "Required after photos" on a lot: the office may still override, but must say why, and it goes in the job's history.
      const lotRule = missing.length > 0 && (await loadAfterPhotoRules(admin, orgId)).lot && (await jobIsOnLot(admin, orgId, job.id))
      if (body.override === true && lotRule) {
        const why = cleanOverrideReason(body.reason)
        if (!why.ok) return NextResponse.json({ error: why.error, needsReason: true, missingPhotoTags: missing }, { status: 400 })
        overrideNote = { missing: missingAfterPhotoWords(missing), reason: why.reason }
      }
      if (body.override !== true && missing.length > 0 && (lotRule || (await loadJobPhotoRule(admin, orgId, [job.id]))(trade.trade, job.id))) {
        return NextResponse.json(
          { error: 'Required photos are missing for this trade', missingPhotoTags: missing },
          { status: 409 }
        )
      }
    }
    // The job's checklist (lib/job-checklist.ts): open items stop the office too, unless they say "complete anyway"
    // (`checklistOverride: true`, jobs:edit, checked above); the override is a History line with who and when.
    const lock = await jobChecklistLock(admin, orgId, job.id)
    if (lock === 'unknown') return NextResponse.json({ error: 'Could not check the job’s checklist. Try again.' }, { status: 503 })
    if (lock && body.checklistOverride !== true) return NextResponse.json({ error: 'Checklist not finished', checklistOpen: lock }, { status: 409 })
    if (lock) checklistNote = lock.replace(/^Finish the checklist first: /, '')
    update = { status: 'completed', completed_at: new Date().toISOString(), completed_by: ctx.profile.id }
  } else if (action === 'reopen') {
    if (trade.status !== 'completed') return NextResponse.json({ ok: true })
    update = {
      status: trade.scheduled_date && trade.assigned_sub_id ? 'scheduled' : 'pending',
      completed_at: null,
      completed_by: null,
    }
  } else {
    if (trade.status === 'completed') {
      return NextResponse.json({ error: 'Reopen a completed trade before removing it' }, { status: 400 })
    }
    update = {
      status: 'cancelled',
      scheduled_date: null,
      install_days: null,
      assigned_sub_id: null,
      crew_link_token: null,
    }
  }

  const { error } = await admin.from('work_orders').update(update).eq('id', trade.id).eq('org_id', orgId)
  if (error) {
    console.error('[job trades PATCH]', action, error)
    return NextResponse.json({ error: 'Failed to update trade' }, { status: 500 })
  }

  // Only after the trade is actually off the job: the sub is emailed a
  // cancellation here, which must never happen for a trade that still stands.
  // `trade` was read before the update, so it still carries the event ids.
  if (action === 'remove') {
    const removal = await removeInstallFromCalendar(admin, { trade, schedulingUserId: ctx.authUser.id })
    calendarWarning = removal.warning ?? null
  }

  const derived = await syncJobScheduleFromTrades(admin, orgId, job.id, {
    revertToMaterials: action === 'remove',
    changedBy: ctx.profile.id,
  })
  // The job's history: this trade's work marked done / reopened / removed (never blocks the change).
  {
    const tradeName = tradeLabel(trade.trade, await loadOrgTrades(admin, orgId).catch(() => undefined))
    const words = action === 'complete' ? ['In progress', 'Done'] : action === 'reopen' ? ['Done', 'In progress'] : ['On the job', 'Removed']
    await recordJobChanges(admin, orgId, job.id, ctx.profile.id, 'schedule', [
      { field: 'trade_status', label: `${tradeName} work`, old: words[0], new: words[1] },
      ...(overrideNote ? [{ field: 'after_photos_override', label: `${tradeName} done without all after photos`, old: `Missing: ${overrideNote.missing}`, new: overrideNote.reason }] : []),
      ...(checklistNote ? [{ field: 'checklist_override', label: `${tradeName} done with the checklist not finished`, old: `Open: ${checklistNote}`, new: 'Completed anyway' }] : []),
    ])
  }
  return NextResponse.json({ ok: true, jobStatus: derived?.status ?? job.status, calendarWarning })
}
