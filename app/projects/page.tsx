export const dynamic = 'force-dynamic'

import { categoryScopeOf } from '@/lib/category-scope'
import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import ProjectsView from '@/components/projects/ProjectsView'
import { notFound } from 'next/navigation'
import { canAccessProjectsFromPermissionNames, isBarredFromProjectsUi } from '@/lib/permissions'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { loadProjectsList, projectsAccess } from '@/lib/projects-list-db'

export default async function ProjectsPage() {
  const { profile, authUser } = await requireAuth()
  // A person limited to some work categories does not get this page (it is not split by category).
  if (categoryScopeOf(profile).limited) notFound()
  const supabase = createServiceClient()
  const projectPermissions = await resolveEffectivePermissionNames(supabase, authUser.id, profile)
  if (
    isBarredFromProjectsUi(profile.role) ||
    !canAccessProjectsFromPermissionNames(projectPermissions)
  ) {
    notFound()
  }

  const access = await projectsAccess(supabase, profile, projectPermissions)
  const { rows, trades, error } = await loadProjectsList(supabase, profile, access)
  return <ProjectsView rows={rows} trades={trades} projectsError={error} userId={profile.id} showWork={access.work} showOwed={access.owed} showTotals={access.totals} />
}
