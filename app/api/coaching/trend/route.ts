import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { toZonedTime, fromZonedTime } from 'date-fns-tz'
import {
  getSitOutcomeNormalizedIdSet,
  type InspectionOutcomeConfigRow,
} from '@/lib/inspection-outcomes'
import { coachingPeople, isCoachingManager, mayCoach, MEMBER_COLUMNS, shownMembers, withLanes, type CoachedMember } from '@/lib/coaching-access'
import { chunks } from '@/lib/id-chunks'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { loadCoachingData, loadSitsAndSales } from '@/lib/coaching-data'
import { seesCoachDollars } from '@/lib/coaching-dollars'
import { coachForecast, keptCoachRecords, quotesSentBy } from '@/lib/coaching-forecast'
import { coachCard, NO_GOALS, workOn } from '@/lib/coaching-goal'
import { loadCoachGoals } from '@/lib/coaching-goals-db'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { matchedCloseRate } from '@/lib/coaching-rate'
import { coachingSeries } from '@/lib/coaching-trend'
import { orgFeatureOffResponse } from '@/lib/org-features-server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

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
    const db = orgDb(supabase, profile.org_id)
    const people = userId ? [userId] : await coachingPeople(supabase, profile)
    const manages = !userId && isCoachingManager(profile.role) && !(people?.length === 1 && people[0] === profile.id)
    const memberDetails = await withLanes(supabase, profile.org_id, manages
      ? await shownMembers(supabase, profile, people)
      : (await Promise.all(chunks(people ?? []).map(part => fetchSupabaseAllPages<CoachedMember>((from, to) => db.from('users').select(MEMBER_COLUMNS).in('id', part).order('id').range(from, to))))).flat())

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
    const byMonth = lookback !== '4w' && lookback !== '2mo'
    const overallEnd = buckets[buckets.length - 1].end

    // The close rate looks back a year whatever the period on screen (every period starts inside it); the sits of the period are cut from the same rows.
    const now = new Date()
    const yearAgo = new Date(now.getTime() - 365 * 86_400_000)
    // Someone who coaches everyone sees the company's own totals: every inspection, also one set by someone who has left.
    const whole = manages && people === null
    type Member = CoachedMember & { setter: boolean; sells: boolean }
    // A manager's table says what each person should work on, from the very records and rules their card uses.
    const [records, goals, perms] = manages
      ? await Promise.all([keptCoachRecords(supabase, profile.org_id, memberDetails, whole, now), loadCoachGoals(supabase, profile.org_id, memberDetails.map(m => m.id)), resolveEffectivePermissionNames(supabase, profile.id, profile)])
      : [null, null, null]
    /** Their card's own title, from the same answer and the same goals. Never a dollar: only what to work on is sent. */
    const workOnOf = (member: Member) => {
      if (!records || !goals || !perms) return {}
      const g = goals.get(member.id)
      const answer = coachForecast(records, member, { others: memberDetails, dollars: seesCoachDollars(profile, perms, member.id) })
      return { workOn: workOn(coachCard(answer, g?.goals ?? NO_GOALS, g?.commissionRate ?? null, member.id === profile.id)) }
    }
    const ownRead = records ? null : loadSitsAndSales(supabase, profile.org_id, sitOutcomeIdSet, yearAgo.toISOString(), now.toISOString())
    const [data, matched] = records ? [records.data, records.matched] : await Promise.all([loadCoachingData(supabase, profile.org_id, memberDetails.map(m => m.id), ownRead!.then(h => h.sits), overallStart.toISOString(), overallEnd.toISOString()), ownRead!])
    // A company that sells by quote is counted in quotes.
    const byQuotes = records?.shape === 'quotes'
    const series = (people: Member[], group: 'person' | 'team' | 'whole' = 'team') => {
      const counted = coachingSeries(people, data, buckets, group)
      // This month is not over: never drawn or read as a drop from the full ones before it. (Weeks here always end today.)
      const base = { ...counted, buckets: counted.buckets.map((b, i) => (byMonth && buckets[i].end > now ? { ...b, soFar: true } : b)), close: matchedCloseRate(group === 'whole' ? null : people, matched, now) }
      if (!records || !byQuotes) return base
      const { at, approved } = quotesSentBy(records, group === 'whole' ? null : people)
      const sent = buckets.map(b => at.filter(t => t >= b.start.getTime() && t <= b.end.getTime()).length)
      return { ...base, close: approved, quotes: sent.reduce((n, v) => n + v, 0), buckets: base.buckets.map((b, i) => ({ ...b, quotes: sent[i] })) }
    }

    const result = memberDetails.map(member => {
      const tid = member.team_id
      const rid = tid ? teamToRegion[tid] ?? null : null
      return {
        id: member.id,
        name: member.full_name || 'Unknown',
        role: member.role,
        setter: member.setter,
        ...series([member], 'person'),
        ...workOnOf(member),
        team_id: tid ?? null,
        region_id: rid,
        region_name: rid ? regionNames[rid] ?? null : null,
      }
    })

    // Totals count each inspection, sit and sale once. Only a manager gets a team, only an admin gets regions.
    const viewingAll = !userId && isCoachingManager(profile.role)
    const team = viewingAll ? series(memberDetails, whole ? 'whole' : 'team') : null
    const regions = viewingAll && profile.role === 'admin'
      ? Object.fromEntries(
          Array.from(new Set(result.map(m => m.region_id ?? ''))).map(key => [
            key,
            series(memberDetails.filter(m => ((m.team_id ? teamToRegion[m.team_id] : null) ?? '') === key)),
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
      shape: byQuotes ? 'quotes' : 'field',
    })
  } catch (error) {
    console.error('[coaching/trend]', error)
    return NextResponse.json({ error: 'The numbers could not be loaded. Try again.' }, { status: 500 })
  }
}
