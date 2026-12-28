import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { toZonedTime, fromZonedTime } from 'date-fns-tz'
import {
  getSitOutcomeNormalizedIdSet,
  normalizeInspectionOutcomeId,
  type InspectionOutcomeConfigRow,
} from '@/lib/inspection-outcomes'
import { coachingPeople, isCoachingManager, mayCoach } from '@/lib/coaching-access'
import { chunks } from '@/lib/id-chunks'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { saleKeyOf } from '@/lib/reporting/period-metrics'
import { coachingSeries, type CoachingAppt, type CoachingData } from '@/lib/coaching-trend'
import { orgFeatureOffResponse } from '@/lib/org-features-server'

export const dynamic = 'force-dynamic'

const TIMEZONE = 'America/New_York'

type Lookback = '4w' | '2mo' | '3mo' | '6mo' | '12mo' | 'ytd' | 'prev_quarter'

/** ET midnight (start of day) → UTC Date */
function etDayStart(year: number, month: number, day: number): Date {
  return fromZonedTime(new Date(year, month, day, 0, 0, 0, 0), TIMEZONE)
}

/** ET end-of-day (23:59:59.999) → UTC Date */
function etDayEnd(year: number, month: number, day: number): Date {
  return fromZonedTime(new Date(year, month, day, 23, 59, 59, 999), TIMEZONE)
}

function getBuckets(lookback: Lookback): { label: string; start: Date; end: Date }[] {
  // Use toZonedTime so year/month/date accessors reflect ET, not server local time
  const nowEt = toZonedTime(new Date(), TIMEZONE)
  const y = nowEt.getFullYear()
  const mo = nowEt.getMonth()
  const d = nowEt.getDate()
  const buckets: { label: string; start: Date; end: Date }[] = []

  if (lookback === '4w' || lookback === '2mo') {
    const weeks = lookback === '4w' ? 4 : 8
    for (let i = weeks - 1; i >= 0; i--) {
      const endDay  = new Date(y, mo, d - i * 7)
      const startDay = new Date(y, mo, d - i * 7 - 6)
      const start = etDayStart(startDay.getFullYear(), startDay.getMonth(), startDay.getDate())
      const end   = etDayEnd(endDay.getFullYear(), endDay.getMonth(), endDay.getDate())
      const label = startDay.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      buckets.push({ label, start, end })
    }
    return buckets
  }

  if (lookback === 'ytd') {
    const monthCount = mo + 1
    for (let i = 0; i < monthCount; i++) {
      const startDay = new Date(y, i, 1)
      const endDay   = new Date(y, i + 1, 0) // last day of month
      const start = etDayStart(startDay.getFullYear(), startDay.getMonth(), startDay.getDate())
      const end   = etDayEnd(endDay.getFullYear(), endDay.getMonth(), endDay.getDate())
      const label = startDay.toLocaleDateString('en-US', { month: 'short' })
      buckets.push({ label, start, end })
    }
    return buckets
  }

  if (lookback === 'prev_quarter') {
    const currentQ = Math.floor(mo / 3)
    const prevQ = currentQ === 0 ? 3 : currentQ - 1
    const year = currentQ === 0 ? y - 1 : y
    for (let m = 0; m < 3; m++) {
      const month = prevQ * 3 + m
      const startDay = new Date(year, month, 1)
      const endDay   = new Date(year, month + 1, 0)
      const start = etDayStart(startDay.getFullYear(), startDay.getMonth(), startDay.getDate())
      const end   = etDayEnd(endDay.getFullYear(), endDay.getMonth(), endDay.getDate())
      const label = startDay.toLocaleDateString('en-US', { month: 'short' })
      buckets.push({ label, start, end })
    }
    return buckets
  }

  // 3mo, 6mo, 12mo
  const monthMap: Record<string, number> = { '3mo': 3, '6mo': 6, '12mo': 12 }
  const months = monthMap[lookback] ?? 4
  for (let i = months - 1; i >= 0; i--) {
    const startDay = new Date(y, mo - i, 1)
    const endDay   = new Date(y, mo - i + 1, 0)
    const start = etDayStart(startDay.getFullYear(), startDay.getMonth(), startDay.getDate())
    const end   = etDayEnd(endDay.getFullYear(), endDay.getMonth(), endDay.getDate())
    const label = startDay.toLocaleDateString('en-US', { month: 'short', year: '2-digit' })
    buckets.push({ label, start, end })
  }
  return buckets
}

export async function GET(request: NextRequest) {
  try {
    const { profile } = await requireAuthApi()
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff
    const supabase = createServiceClient()

    const params = request.nextUrl.searchParams
    const lookback = (params.get('lookback') || '3mo') as Lookback
    const userId = params.get('userId') || null

    // Their own numbers, or someone they manage.
    if (userId && !(await mayCoach(supabase, profile, userId))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Whose rows: the one asked for, else everyone this person coaches who is active and shown in reports. (team_id -> region for the admin drill-down)
    type Member = { id: string; full_name: string | null; role: string; team_id: string | null }
    const db = orgDb(supabase, profile.org_id)
    const people = userId ? [userId] : await coachingPeople(supabase, profile)
    const manages = !userId && isCoachingManager(profile.role) && !(people?.length === 1 && people[0] === profile.id)
    const read = (idsIn: string[] | null) =>
      fetchSupabaseAllPages<Member>((from, to) => {
        let q = db.from('users').select('id, full_name, role, team_id')
        if (idsIn) q = q.in('id', idsIn)
        if (manages) q = q.eq('active', true).neq('show_in_reports', false)
        return q.order('id').range(from, to)
      })
    let memberDetails = people ? (await Promise.all(chunks(people).map(read))).flat() : await read(null)

    if (memberDetails.length === 0) {
      return NextResponse.json({ members: [], lookback, bucketCount: getBuckets(lookback).length })
    }

    const teamIds = Array.from(new Set(memberDetails.map(m => m.team_id).filter(Boolean) as string[]))
    const teamToRegion: Record<string, string | null> = {}
    const regionNames: Record<string, string> = {}
    if (teamIds.length > 0) {
      const teamRows = await fetchSupabaseAllPages<{ id: string; region_id: string | null }>((from, to) => db.from('teams').select('id, region_id').in('id', teamIds).order('id').range(from, to))
      const regionIds = Array.from(
        new Set(teamRows.map(t => t.region_id).filter(Boolean) as string[])
      )
      for (const t of teamRows) {
        teamToRegion[t.id] = t.region_id
      }
      if (regionIds.length > 0) {
        for (const r of await fetchSupabaseAllPages<{ id: string; name: string }>((from, to) => db.from('regions').select('id, name').in('id', regionIds).order('id').range(from, to))) {
          regionNames[r.id] = r.name
        }
      }
    }

    // A regional manager is listed only when they are on one of the region's teams, as before.
    if (manages && profile.role === 'regional_manager') memberDetails = memberDetails.filter(m => m.id !== profile.id || (!!m.team_id && teamToRegion[m.team_id] === profile.region_id))

    let viewerRegion: { id: string; name: string } | null = null
    if (profile.role === 'regional_manager' && profile.region_id) {
      const { data: vr } = await supabase
        .from('regions')
        .select('id, name')
        .eq('id', profile.region_id)
        .eq('org_id', profile.org_id)
        .maybeSingle()
      if (vr) viewerRegion = { id: vr.id, name: vr.name }
    }

    // Get sit outcome config
    const { data: orgData, error: orgError } = await supabase
      .from('orgs')
      .select('settings')
      .eq('id', profile.org_id)
      .single()

    // Without the company's outcome list every sit would count as nothing.
    if (orgError) throw new Error(orgError.message)

    const sitOutcomeIdSet = getSitOutcomeNormalizedIdSet(
      orgData?.settings?.inspection_outcomes as InspectionOutcomeConfigRow[] | undefined
    )

    const buckets = getBuckets(lookback)
    const overallStart = buckets[0].start
    const overallEnd = buckets[buckets.length - 1].end

    // Everything in the full range, past the database's 1,000-row stop, in a fixed order; bucketed in memory. A read that fails is an error
    // (below), never a 0. The people's ids come from the company's own user rows, never straight from the request.
    const from0 = overallStart.toISOString()
    const to0 = overallEnd.toISOString()
    type SitRow = { id: string; owner_user_id: string | null; setter_user_id: string | null; inspection_outcome: string | null; inspection_outcome_at: string | null }
    const [apptParts, sitRows, saleRows] = await Promise.all([
      Promise.all(chunks(memberDetails.map(m => m.id)).map(part => {
        const ids = part.join(',')
        return fetchSupabaseAllPages<CoachingAppt>((from, to) =>
          db
            .from('scheduled_appointments')
            .select('id, canvasser_user_id, closer_user_id, created_at, appointment_type, status')
            .or(`canvasser_user_id.in.(${ids}),closer_user_id.in.(${ids})`)
            .gte('created_at', from0)
            .lt('created_at', to0)
            .order('created_at')
            .order('id')
            .range(from, to)
        )
      })),
      fetchSupabaseAllPages<SitRow>((from, to) =>
        db
          .from('opportunities')
          .select('id, owner_user_id, setter_user_id, inspection_outcome, inspection_outcome_at')
          .not('inspection_outcome', 'is', null)
          .not('inspection_outcome_at', 'is', null)
          .gte('inspection_outcome_at', from0)
          .lt('inspection_outcome_at', to0)
          .order('inspection_outcome_at')
          .order('id')
          .range(from, to)
      ),
      fetchSupabaseAllPages<Record<string, unknown>>((from, to) =>
        db
          // `rpt_sales`, the ONE definition of a sale (signed agreements + door soft wash sales), credited as the boards credit it.
          .from('rpt_sales')
          .select('contract_id, opportunity_id, agreement_type, signed_at, closer_user_id, setter_user_id')
          .gte('signed_at', from0)
          .lt('signed_at', to0)
          .order('signed_at', { ascending: false })
          .order('contract_id')
          .range(from, to)
      ),
    ])

    // An inspection set by one person for another can come back in two parts: once each.
    const allAppts = Array.from(new Map(apptParts.flat().map(a => [a.id, a])).values())
    const allSitRows = sitRows.filter(o => sitOutcomeIdSet.has(normalizeInspectionOutcomeId(o.inspection_outcome)))
    // Each sale once (a split deal's two agreements = one sale; a door soft wash = its own sale).
    const saleSeen = new Set<string>()
    const allSales: Array<{ owner_user_id: string | null; setter_user_id: string | null; signed_at: string | null }> = []
    for (const r of saleRows) {
      const key = saleKeyOf(r)
      if (!key || saleSeen.has(key)) continue
      saleSeen.add(key)
      allSales.push({
        owner_user_id: (r.closer_user_id as string | null) ?? null,
        setter_user_id: (r.setter_user_id as string | null) ?? null,
        signed_at: (r.signed_at as string | null) ?? null,
      })
    }

    const data: CoachingData = {
      appts: allAppts,
      sits: allSitRows.map(o => ({ setter_user_id: o.setter_user_id, owner_user_id: o.owner_user_id, at: o.inspection_outcome_at })),
      sales: allSales.map(o => ({ setter_user_id: o.setter_user_id, owner_user_id: o.owner_user_id, at: o.signed_at })),
    }

    const result = memberDetails.map(member => {
      const tid = member.team_id
      const rid = tid ? teamToRegion[tid] ?? null : null
      return {
        id: member.id,
        name: member.full_name || 'Unknown',
        role: member.role,
        ...coachingSeries([member], data, buckets),
        team_id: tid ?? null,
        region_id: rid,
        region_name: rid ? regionNames[rid] ?? null : null,
      }
    })

    // Totals count each inspection, sit and sale once. Only a manager gets a team, only an admin gets regions.
    const viewingAll = !userId && isCoachingManager(profile.role)
    const team = viewingAll ? coachingSeries(memberDetails, data, buckets) : null
    const regions = viewingAll && profile.role === 'admin'
      ? Object.fromEntries(
          Array.from(new Set(result.map(m => m.region_id ?? ''))).map(key => [
            key,
            coachingSeries(result.filter(m => (m.region_id ?? '') === key), data, buckets),
          ])
        )
      : {}

    return NextResponse.json({
      members: result,
      team,
      regions,
      lookback,
      bucketCount: buckets.length,
      viewerRegion,
    })
  } catch (error) {
    console.error('[coaching/trend]', error)
    return NextResponse.json({ error: 'The numbers could not be loaded. Try again.' }, { status: 500 })
  }
}
