export const dynamic = 'force-dynamic'

import { recordScopeOf } from '@/lib/category-scope'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import CheckupList from '@/components/checkups/CheckupList'
import Nav from '@/components/Nav'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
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
    { id: 'overdue', title: 'Due now', empty: 'Nothing due right now.', rows: open.filter((c) => c.status === 'due' && c.due_on <= today) },
    { id: 'booked', title: 'Booked', empty: 'No visits booked.', rows: open.filter((c) => c.status === 'booked') },
    { id: 'soon', title: `Coming up (next ${CHECKUP_LEAD_DAYS} days)`, empty: 'Nothing coming up.', rows: open.filter((c) => c.status === 'due' && c.due_on > today && c.due_on <= soon) },
    {
      id: 'closed',
      title: 'Done in the last 90 days',
      empty: 'Nothing closed yet.',
      rows: closed,
    },
  ]

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <PageShell>
        <PageHeader title="Checkups" subtitle="Inspections and check-in calls for customers after their install." className="pb-0" />
        {!settings.enabled && (
          <p className="rounded-ui border border-surface-line bg-surface p-4 text-ui-base text-ink">
            Checkups are off. <Link href="/admin/s/jobs#checkups" className="font-semibold underline">Turn them on in Settings</Link>.
          </p>
        )}
        {settings.enabled && !settings.assigneeUserId && (
          <p className="rounded-ui border border-amber-600 bg-amber-50 p-4 text-ui-base text-ink">
            Nobody is assigned to checkups yet. <Link href="/admin/s/jobs#checkups" className="font-semibold underline">Pick a person in Settings</Link>.
          </p>
        )}
        {loadError && <p className="rounded-ui border border-red-700 bg-red-50 p-4 text-ui-base text-ink">Checkups couldn’t fully load. Refresh to try again.</p>}
        <CheckupList today={today} sections={sections} people={booking?.people ?? []} tzLabel={booking?.tzLabel ?? ''} failed={loadError} />
      </PageShell>
    </div>
  )
}
