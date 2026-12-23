export const dynamic = 'force-dynamic'

import { notFound } from 'next/navigation'

import TeamDirectory, { type CardStatus } from '@/components/team/TeamDirectory'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { categoryScopeOf } from '@/lib/category-scope'
import { cn } from '@/lib/cn'
import { loadDirectory } from '@/lib/directory-db'
import { createServiceClient } from '@/lib/supabase/service'
import { teamAccessOf } from '@/lib/team-access'
import { loadTeamPresence } from '@/lib/team-presence'
import { teamSummary, type TeamStatusTone } from '@/lib/team-status'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { isFieldRole } from '@/lib/threads/visibility'

const DOT: Record<TeamStatusTone, string> = { green: 'bg-green-600', amber: 'bg-amber-600', blue: 'bg-blue-600', red: 'bg-red-600', muted: 'bg-stone-500' }

/**
 * Team — who's where and the company directory. Every signed-in staff member; lib/directory-db.ts decides which cards they get,
 * lib/team-access.ts what a status may say. A subcontractor's own login gets a plain 404.
 */
export default async function TeamPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const directory = await loadDirectory(admin, profile, authUser.id)
  if (!directory) notFound()
  const viewer = await resolveThreadViewer(admin, profile)
  const access = teamAccessOf({ viewer, role: profile.role, field: viewer.fieldRoleLike === true || isFieldRole(viewer), limited: categoryScopeOf(profile).limited })
  // A status read that fails leaves the phone numbers standing.
  const presence = await loadTeamPresence(admin, profile, authUser.id, { places: access.places, clockAlerts: access.clockAlerts }).catch((e) => {
    console.error('team: status failed', e)
    return null
  })

  const statuses: CardStatus = Object.fromEntries((presence?.people ?? []).map((p) => [`staff:${p.userId}`, { status: p.status, hours: p.hours }]))
  // Staff in "who's where" order (alerts, on a job, ..., offline); everything else keeps its list order, after staff.
  const rank = new Map((presence?.people ?? []).map((p, i) => [`staff:${p.userId}`, i]))
  const entries = [...directory.entries].sort((a, b) => (a.kind === 'staff' && b.kind === 'staff' ? (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0 : 0))
  const summary = teamSummary((presence?.people ?? []).filter((p) => entries.some((e) => e.id === `staff:${p.userId}`)))

  return (
    <PageShell width="detail">
      <PageHeader title="Team" />
      {summary.length > 0 ? (
        <ul aria-label="Right now" className="flex flex-wrap gap-2">
          {summary.map((s) => (
            <li key={s.key} className="inline-flex min-h-9 items-center gap-2 rounded-full border border-surface-line bg-surface px-3 text-ui-sm font-semibold text-ink">
              <span aria-hidden="true" className={cn('h-2.5 w-2.5 rounded-full', DOT[s.tone])} />
              {s.label}
            </li>
          ))}
        </ul>
      ) : null}
      <TeamDirectory directory={{ ...directory, entries }} statuses={statuses} />
    </PageShell>
  )
}
