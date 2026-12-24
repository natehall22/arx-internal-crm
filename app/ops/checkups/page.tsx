export const dynamic = 'force-dynamic'

import { recordScopeOf } from '@/lib/category-scope'
import { redirect } from 'next/navigation'

import CheckupsView from '@/components/checkups/CheckupsView'
import { requireAuth } from '@/lib/auth'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { ensureCheckups, loadCheckupBookingContext, loadCheckups, loadCheckupSettings } from '@/lib/checkups'
import { CHECKUP_LEAD_DAYS } from '@/lib/checkups-settings'
import { addDaysToDateOnly } from '@/lib/install-calendar'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'

/** Jobs → Checkups: past customers due an inspection or a check-in call, and what came of each. */
export default async function CheckupsPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const { canJobBoard } = await resolveOpsAccess(admin, authUser.id, profile)
  if (!canJobBoard) redirect('/today')

  const scope = recordScopeOf(profile)
  const settings = await loadCheckupSettings(admin, profile.org_id)
  let loadError = false
  if (settings.enabled) {
    await ensureCheckups(admin, profile.org_id).catch((e) => {
      console.error('checkups: ensure failed', e)
      loadError = true
    })
  }
  // Today on the company's own clock (not the fixed business zone): the booking context carries it; if it can't load, read it alone.
  const booking = await loadCheckupBookingContext(admin, profile.org_id).catch(() => null)
  const today = booking?.today ?? (await orgTodayYmd(admin, profile.org_id))
  const soon = addDaysToDateOnly(today, CHECKUP_LEAD_DAYS)
  const closedSince = new Date(Date.now() - 90 * 86_400_000).toISOString()
  const fail = (e: unknown) => {
    console.error('checkups: load failed', e)
    loadError = true
    return []
  }
  const [open, closed] = await Promise.all([
    loadCheckups(admin, profile.org_id, { open: true, scope }).catch(fail),
    loadCheckups(admin, profile.org_id, { closedSince, limit: 200, scope }).catch(fail),
  ])
  const sections = [
    { id: 'overdue', title: 'Due now', rows: open.filter((c) => c.status === 'due' && c.due_on <= today) },
    { id: 'booked', title: 'Booked', rows: open.filter((c) => c.status === 'booked') },
    { id: 'soon', title: `Coming up (next ${CHECKUP_LEAD_DAYS} days)`, rows: open.filter((c) => c.status === 'due' && c.due_on > today && c.due_on <= soon) },
    {
      id: 'closed',
      title: 'Done in the last 90 days',
      rows: closed,
    },
  ]

  return (
    <CheckupsView enabled={settings.enabled} assigned={!!settings.assigneeUserId} loadError={loadError} today={today} sections={sections} people={booking?.people ?? []} tzLabel={booking?.tzLabel ?? ''} />
  )
}
