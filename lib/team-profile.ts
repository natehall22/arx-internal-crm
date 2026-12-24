/**
 * The profile panel behind each Team page card (server only, read-only). The card must be on the viewer's own directory
 * (lib/directory-db.ts: company, field-role and per-list rules), then each section is added only as `teamAccessOf` allows.
 * No new math: status and hours from lib/team-status-server.ts, weekly numbers from lib/reporting/period-metrics.ts, open deals by
 * OPEN_DEAL_STATUSES. Activity shows what happened and when, never the words. Company-scoped through orgDb.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf } from '@/lib/category-scope'
import { addDaysYmd } from '@/lib/service-plans'
import { tradeHoursOn } from '@/lib/dispatch'
import { hmLabel } from '@/lib/checkup-booking'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import type { DirectoryEntry } from '@/lib/directory'
import { loadDirectory } from '@/lib/directory-db'
import { signStoredDocument } from '@/lib/files/stored-document'
import { REQUIRED_FINAL_PHOTO_TAGS, WORK_DONE_PHOTO_TAG } from '@/lib/final-photo-tags'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { OPEN_DEAL_STATUSES } from '@/lib/pipeline-stage'
import { fetchPeriodMetricRows, getContactDispositionIdSet, summarizePeriodRows } from '@/lib/reporting/period-metrics'
import { isOwnerProfile, isSuperAdmin } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'
import { teamAccessOf } from '@/lib/team-access'
import { loadTeamPresence } from '@/lib/team-presence'
import type { TeamStatus } from '@/lib/team-status'
import { resolveThreadViewer, type ViewerProfile } from '@/lib/threads/viewer'
import { isFieldRole } from '@/lib/threads/visibility'
import { zonedDayBounds } from '@/lib/reporting/report-spec'
import { orgTimeZone, ymdInZone } from '@/lib/timezone'

export type ScheduleItem = { time: string; what: string; where: string | null; href: string | null }
export type TeamProfile = {
  entry: DirectoryEntry
  self: boolean
  /** null = the company turned team status off, or this card is not a person or crew. */
  presence: TeamStatus | null
  /** A person's paid hours this pay week; null = none, or this viewer may not see hours. */
  hours: string | null
  /** null = not a person or crew. */
  schedule: ScheduleItem[] | null
  numbers: { doors: number; sits: number; sales: number } | null
  deals: { count: number; rows: Array<{ label: string; href: string }> } | null
  activity: Array<{ label: string; at: string; href: string | null }> | null
  crew: { members: Array<{ name: string; status: TeamStatus | null; hours: string | null }>; photos: string[] | null } | null
  admin: { editHref: string | null; resetTwoStep: boolean; deactivate: boolean; payHref: string | null } | null
  /** Your own card. */
  mine: { phone: string } | null
}

type Profile = ViewerProfile & { org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null }
type Auth = { authUser: { id: string }; profile: Profile; support?: unknown }
type Row = Record<string, unknown>

const ACTIVITY_WORDS: Record<string, string> = { note: 'Added a note', call: 'Logged a call', text: 'Logged a text', email: 'Logged an email', visit: 'Logged a visit' }
/** At most this many open deals are listed on one card (the count is always the full one). */
const DEALS_LISTED = 50
const UUID = /^[0-9a-f-]{36}$/i

const rowsOf = (r: { data: unknown; error: { message: string } | null }): Row[] => {
  if (r.error) throw new Error(r.error.message)
  return (r.data ?? []) as Row[]
}
/** One section failing leaves it empty; it never fails the card (the number is what people came for). */
const soft = async <T>(label: string, run: () => Promise<T>): Promise<T | null> => {
  try {
    return await run()
  } catch (e) {
    console.error(`team profile: ${label} failed`, e)
    return null
  }
}

export async function loadTeamProfile(admin: SupabaseClient, auth: Auth, id: string, now = new Date()): Promise<TeamProfile | null> {
  const { profile, authUser } = auth
  const viewer = await resolveThreadViewer(admin, profile)
  const entry = (await loadDirectory(admin, profile, authUser.id, { viewer, only: id }))?.entries[0]
  if (!entry) return null

  const orgId = profile.org_id
  const db = orgDb(admin, orgId)
  const recordId = id.split(':')[1] ?? ''
  const person = entry.kind === 'staff'
  const crewCard = (entry.kind === 'crew' || entry.kind === 'sub') && UUID.test(recordId)
  const self = person && recordId === profile.id
  const out: TeamProfile = { entry, self, presence: null, hours: null, schedule: null, numbers: null, deals: null, activity: null, crew: null, admin: null, mine: null }

  const field = viewer.fieldRoleLike === true || isFieldRole(viewer)
  const access = teamAccessOf({ viewer, role: profile.role, field, limited: categoryScopeOf(profile).limited })

  if (self) {
    const { data } = await db.from('users').select('phone').eq('id', profile.id).maybeSingle()
    if (!auth.support) out.mine = { phone: String((data as { phone?: string | null } | null)?.phone ?? '') }
  }

  if (person && !self) {
    const superuser = isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile)
    const links = {
      editHref: superuser && !field ? `/admin/users?edit=${recordId}` : null,
      resetTwoStep: !field && !auth.support && isOwnerProfile(profile),
      deactivate: superuser && !field,
      payHref: !field && isPayrollAdminRole(profile.role) ? '/admin/comp-plans' : null,
    }
    if (links.editHref || links.resetTwoStep || links.deactivate || links.payHref) out.admin = links
  }

  if (!person && !crewCard) return out

  const { data: org } = await admin.from('orgs').select('settings, timezone').eq('id', orgId).maybeSingle()
  const orgRow = (org ?? {}) as { settings?: { canvass_dispositions?: never[] } | null; timezone?: string | null }
  const zone = orgTimeZone(orgRow.timezone)
  const presence = await soft('status', () => loadTeamPresence(admin, profile, authUser.id, { places: access.places, clockAlerts: access.clockAlerts, now }))

  // Crews this card stands for: the crew itself, or the crews a person belongs to (their scheduled work is that crew's).
  const members = (await soft('crew members', async () =>
    rowsOf(await db.from('crew_members').select('sub_id, user_id').eq(crewCard ? 'sub_id' : 'user_id', recordId))
  )) ?? []

  if (person) {
    out.presence = presence?.byUser.get(recordId) ?? null
    out.hours = presence?.people.find((x) => x.userId === recordId)?.hours ?? null
  }

  const showPlace = self || access.places
  out.schedule = await soft('schedule', async () => {
    const today = ymdInZone(now, zone)
    const day = zonedDayBounds('appointments', today, today, zone)
    const crewIds = crewCard ? [recordId] : Array.from(new Set(members.map((m) => String(m.sub_id))))
    // Started yesterday too: a crew booking can run two days (the Today screen's rule, `tradeHoursOn`, decides which days).
    const workQuery = () => db.from('work_orders').select('id, job_id, title, work_order_number, address, scheduled_date, install_days, scheduled_time_start, status, assigned_user_id, assigned_sub_id').gte('scheduled_date', addDaysYmd(today, -1)).lte('scheduled_date', today).neq('status', 'cancelled').limit(50)
    const [appts, mine, crewWork]: Row[][] = await Promise.all([
      person
        ? db.from('scheduled_appointments').select('id, scheduled_for, address_text').eq('closer_user_id', recordId).in('status', ['scheduled', 'completed']).gte('scheduled_for', day.start).lte('scheduled_for', day.end).order('scheduled_for').limit(50).then(rowsOf)
        : Promise.resolve([] as Row[]),
      person ? workQuery().eq('assigned_user_id', recordId).then(rowsOf) : Promise.resolve([] as Row[]),
      crewIds.length ? workQuery().in('assigned_sub_id', crewIds).then(rowsOf) : Promise.resolve([] as Row[]),
    ])
    const onToday = (w: Row) => w.scheduled_date === today || tradeHoursOn(String(w.scheduled_date), w.install_days, today) > 0
    const work = new Map([...mine, ...crewWork].filter(onToday).map((w) => [String(w.id), w]))
    const items: Array<ScheduleItem & { sort: string }> = [
      ...appts.map((a) => {
        const sort = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(String(a.scheduled_for)))
        return { sort, time: hmLabel(sort), what: 'Appointment', where: showPlace ? ((a.address_text as string | null) ?? null) : null, href: null }
      }),
      ...Array.from(work.values()).map((w) => {
        const start = String(w.scheduled_time_start ?? '')
        return {
          sort: start || '99',
          time: hmLabel(start) || 'Today',
          what: showPlace ? String(w.title || w.work_order_number || 'Job') : 'Job',
          where: showPlace ? ((w.address as string | null) ?? null) : null,
          href: access.crewWork && w.job_id ? `/ops/jobs/${w.job_id}` : null,
        }
      }),
    ]
    return items.sort((a, b) => a.sort.localeCompare(b.sort)).map(({ sort: _sort, ...rest }) => rest)
  })

  if (crewCard) {
    const rows = members.map((m) => String(m.user_id ?? '')).filter(Boolean)
    out.crew = {
      members: rows.flatMap((userId) => {
        const p = presence?.people.find((x) => x.userId === userId)
        // Hours follow the Time screen's own rule (payroll admins, money on): loadTeamPresence leaves them null otherwise.
        return p ? [{ name: p.name, status: presence?.byUser.get(userId) ?? null, hours: p.hours }] : []
      }),
      photos: null,
    }
    if (access.crewWork) {
      out.crew.photos = await soft('photos', async () => {
        const visits = rowsOf(await db.from('work_orders').select('id').eq('assigned_sub_id', recordId).order('scheduled_date', { ascending: false }).limit(60)).map((w) => String(w.id))
        if (!visits.length) return []
        const photos = rowsOf(
          await db.from('photos').select('storage_path').in('work_order_id', visits).in('photo_tag', [...REQUIRED_FINAL_PHOTO_TAGS, WORK_DONE_PHOTO_TAG]).is('deleted_at', null).order('created_at', { ascending: false }).limit(8)
        )
        // Job and visit photos are private files with no generic link: short-lived signed links, for photos already read company-scoped.
        const links = await Promise.all(photos.map((p) => signStoredDocument(admin, orgId, p.storage_path as string, 60 * 10)))
        return links.filter((l): l is string => !!l)
      })
    }
    return out
  }

  const theirRole = await soft('role', async () => String(((await db.from('users').select('role').eq('id', recordId).maybeSingle()).data as { role?: string } | null)?.role ?? ''))

  if (access.numbers && theirRole !== 'field_tech') {
    out.numbers = await soft('numbers', async () => {
      const { start, end } = getDateRangeForTimeFrame('week', zone, false)
      const rows = await fetchPeriodMetricRows(admin, { orgId, startIso: start.toISOString(), endIso: end.toISOString() })
      const s = summarizePeriodRows(rows, new Set([recordId]), { setterLane: isSetterLikeRole(theirRole), contactDispositionIdSet: getContactDispositionIdSet(orgRow.settings?.canvass_dispositions) })
      return { doors: s.doors, sits: s.sits, sales: s.sales }
    })
  }

  if (access.records) {
    out.deals = await soft('deals', async () => {
      const rows = rowsOf(
        await db.from('opportunities').select('id, address_text, customer_id').or(`owner_user_id.eq.${recordId},setter_user_id.eq.${recordId}`).in('status', [...OPEN_DEAL_STATUSES]).order('updated_at', { ascending: false }).limit(500)
      )
      // The panel shows five and opens the rest on request.
      const top = rows.slice(0, DEALS_LISTED)
      const ids = top.map((d) => d.customer_id).filter(Boolean) as string[]
      const names = new Map(ids.length ? rowsOf(await db.from('customers').select('id, name').in('id', ids)).map((c) => [c.id, c.name as string]) : [])
      return { count: rows.length, rows: top.map((d) => ({ label: names.get(d.customer_id) || (d.address_text as string) || 'Deal', href: `/opportunities/${d.id}` })) }
    })
    out.activity = await soft('activity', async () =>
      rowsOf(
        await db.from('activities').select('type, created_at, opportunity_id, audience, deleted_at').eq('user_id', recordId).in('type', Object.keys(ACTIVITY_WORDS)).is('deleted_at', null).order('created_at', { ascending: false }).limit(20)
      )
        // A private note is only its readers' business, even the fact of it.
        .filter((a) => a.audience !== 'private')
        .slice(0, 5)
        .map((a) => ({ label: ACTIVITY_WORDS[String(a.type)] ?? 'Activity', at: String(a.created_at), href: a.opportunity_id ? `/opportunities/${a.opportunity_id}` : null }))
    )
    // Times in the company zone, never a raw stamp.
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    out.activity = out.activity?.map((a) => ({ ...a, at: fmt.format(new Date(a.at)) })) ?? null
  }

  return out
}
