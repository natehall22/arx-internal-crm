import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { MAX_CREW_LINK_GRACE_HOURS, MAX_NOTICE_DELAY_MINUTES, MAX_NOTICE_WINDOW_DAYS, parseCrewDayHours, parseDailyScheduleHour, parseNoticeWindowDays, parseCrewLinkGraceHours, parseNoticeDelayMinutes, parsePushQuietHour, parseWeekStartDay } from '@/lib/crew-day'
import { parseHolidaySettings } from '@/lib/company-holidays'
import { loadCrewDaySettings } from '@/lib/crew-day-db'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { mergeOrgSettings } from '@/lib/org-settings'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'
import { SUBS_ADMIN_ROLES } from '@/lib/subs-access'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Everyone who sees Crews & subcontractors reads it; only owners change it. */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!(SUBS_ADMIN_ROLES as readonly string[]).includes(profile.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  return NextResponse.json({ ...(await loadCrewDaySettings(createServiceClient(), profile.org_id)), canChange: isSuperAdmin(profile) })
}

/** PUT { hours?, weekStartDay?, linkGraceHours?, noticeDelayMinutes?, noticeWindowDays?, dailyScheduleHour?, pushQuietStart?, pushQuietEnd?, holidays? } — owners. Each key is saved only when sent. */
export async function PUT(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can change this.' }, { status: 403 })
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = ((await request.json().catch(() => null)) ?? {}) as { hours?: unknown; weekStartDay?: unknown; linkGraceHours?: unknown; noticeDelayMinutes?: unknown; noticeWindowDays?: unknown; dailyScheduleHour?: unknown; pushQuietStart?: unknown; pushQuietEnd?: unknown; holidays?: unknown }
  const patch: Record<string, unknown> = {}
  if (body.hours !== undefined) {
    const hours = parseCrewDayHours(body.hours)
    if (hours === null) return NextResponse.json({ error: 'Enter hours from 1 to 24' }, { status: 400 })
    patch.crewDayHours = hours
  }
  if (body.weekStartDay !== undefined) {
    const day = parseWeekStartDay(body.weekStartDay)
    if (day === null) return NextResponse.json({ error: 'Pick the day the week starts' }, { status: 400 })
    patch.weekStartDay = day
  }
  if (body.linkGraceHours !== undefined) {
    const grace = parseCrewLinkGraceHours(body.linkGraceHours)
    if (grace === null) return NextResponse.json({ error: `Enter whole hours from 0 to ${MAX_CREW_LINK_GRACE_HOURS}` }, { status: 400 })
    patch.crewLinkGraceHours = grace
  }
  if (body.noticeDelayMinutes !== undefined) {
    const minutes = parseNoticeDelayMinutes(body.noticeDelayMinutes)
    if (minutes === null) return NextResponse.json({ error: `Enter whole minutes from 1 to ${MAX_NOTICE_DELAY_MINUTES}` }, { status: 400 })
    patch.noticeDelayMinutes = minutes
  }
  if (body.noticeWindowDays !== undefined) {
    const days = parseNoticeWindowDays(body.noticeWindowDays)
    if (days === null) return NextResponse.json({ error: `Enter whole days from 0 to ${MAX_NOTICE_WINDOW_DAYS}` }, { status: 400 })
    patch.noticeWindowDays = days
  }
  if (body.dailyScheduleHour !== undefined) {
    const hour = parseDailyScheduleHour(body.dailyScheduleHour)
    if (hour === null) return NextResponse.json({ error: 'Pick a morning hour, or off' }, { status: 400 })
    patch.dailyScheduleHour = hour
  }
  if (body.pushQuietStart !== undefined) {
    const hour = parsePushQuietHour(body.pushQuietStart, { allowOff: true })
    if (hour === null) return NextResponse.json({ error: 'Pick an hour, or off' }, { status: 400 })
    patch.pushQuietStart = hour
  }
  if (body.pushQuietEnd !== undefined) {
    const hour = parsePushQuietHour(body.pushQuietEnd)
    if (hour === null) return NextResponse.json({ error: 'Pick an hour' }, { status: 400 })
    patch.pushQuietEnd = hour
  }
  if (body.holidays !== undefined) {
    const holidays = parseHolidaySettings(body.holidays)
    if (!holidays) return NextResponse.json({ error: 'Each holiday needs a date and a name' }, { status: 400 })
    patch.holidays = holidays
  }
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Enter hours from 1 to 24' }, { status: 400 })
  const { error } = await mergeOrgSettings(createServiceClient(), profile.org_id, patch, { path: [SCHEDULING_SETTINGS_KEY] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ ok: true, ...(patch.crewDayHours !== undefined ? { hours: patch.crewDayHours } : {}), ...(patch.weekStartDay !== undefined ? { weekStartDay: patch.weekStartDay } : {}), ...(patch.crewLinkGraceHours !== undefined ? { linkGraceHours: patch.crewLinkGraceHours } : {}), ...(patch.noticeDelayMinutes !== undefined ? { noticeDelayMinutes: patch.noticeDelayMinutes } : {}), ...(patch.noticeWindowDays !== undefined ? { noticeWindowDays: patch.noticeWindowDays } : {}), ...(patch.dailyScheduleHour !== undefined ? { dailyScheduleHour: patch.dailyScheduleHour } : {}), ...(patch.pushQuietStart !== undefined ? { pushQuietStart: patch.pushQuietStart } : {}), ...(patch.pushQuietEnd !== undefined ? { pushQuietEnd: patch.pushQuietEnd } : {}), ...(patch.holidays !== undefined ? { holidays: patch.holidays } : {}) })
}
