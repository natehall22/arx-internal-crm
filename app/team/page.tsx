export const dynamic = 'force-dynamic'

import { notFound } from 'next/navigation'

import TeamDirectory from '@/components/team/TeamDirectory'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { categoryScopeOf } from '@/lib/category-scope'
import { loadDirectory } from '@/lib/directory-db'
import { createServiceClient } from '@/lib/supabase/service'
import { teamAccessOf } from '@/lib/team-access'
import { cardStatuses, loadTeamPresence } from '@/lib/team-presence'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { isFieldRole } from '@/lib/threads/visibility'

/**
 * Directory — who's where and everyone the company calls. Every signed-in staff member; lib/directory-db.ts decides which cards they get,
 * lib/team-access.ts what a status may say. A subcontractor's own login gets a plain 404.
 */
export default async function TeamPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const viewer = await resolveThreadViewer(admin, profile)
  const directory = await loadDirectory(admin, profile, authUser.id, { viewer })
  if (!directory) notFound()
  const access = teamAccessOf({ viewer, role: profile.role, field: viewer.fieldRoleLike === true || isFieldRole(viewer), limited: categoryScopeOf(profile).limited })
  // A status read that fails leaves the phone numbers standing.
  const presence = await loadTeamPresence(admin, profile, authUser.id, { places: access.places, clockAlerts: access.clockAlerts }).catch((e) => {
    console.error('team: status failed', e)
    return null
  })

  const count = directory.entries.length

  return (
    <PageShell width="detail">
      <PageHeader title="Directory" className="pb-0" meta={<span className="text-gray-700">{count} {count === 1 ? 'contact' : 'contacts'}</span>} />
      <TeamDirectory directory={directory} statuses={cardStatuses(presence)} />
    </PageShell>
  )
}
