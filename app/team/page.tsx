export const dynamic = 'force-dynamic'

import { notFound } from 'next/navigation'

import { TeamList } from '@/components/team/TeamList'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { categoryScopeOf } from '@/lib/category-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { cn } from '@/lib/cn'
import { createServiceClient } from '@/lib/supabase/service'
import { teamSummary, type TeamStatusTone } from '@/lib/team-status'
import { canSeeTeamHours, canViewTeamStatus, loadTeamStatus } from '@/lib/team-status-server'
import { isOrgFeatureOn } from '@/lib/org-features-server'

const DOT: Record<TeamStatusTone, string> = { green: 'bg-green-600', amber: 'bg-amber-600', blue: 'bg-blue-600', red: 'bg-red-600', muted: 'bg-stone-500' }

/** Team — who's where (lib/team-status.ts). Owners and office only, company setting on; everyone else gets a plain 404. */
export default async function TeamPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const [perms, org] = await Promise.all([
    resolveEffectivePermissionNames(admin, authUser.id, profile),
    admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle().then((r) => (r.data as { settings?: unknown } | null)?.settings, () => undefined),
  ])
  if (org === undefined || !(await canViewTeamStatus(admin, profile as never, perms, org))) notFound()
  // Hours this week: only the people who may open Time (payroll admins, money not switched off); everyone else sees status only.
  const withHours = await canSeeTeamHours(admin, profile, await isOrgFeatureOn(profile.org_id, 'timeTracking').catch(() => false))
  const team = await loadTeamStatus(admin, profile.org_id, new Date(), { hideWhere: categoryScopeOf(profile).limited, withHours })
  const summary = teamSummary(team.people)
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
      {!team.heartbeatReady ? <p className="text-ui-sm text-ink-muted">Online and last-seen times start once the database update for them is applied.</p> : null}
      <TeamList people={team.people} variant="grid" />
    </PageShell>
  )
}
