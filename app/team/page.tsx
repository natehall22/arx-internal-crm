export const dynamic = 'force-dynamic'

import { notFound } from 'next/navigation'

import TeamDirectory from '@/components/team/TeamDirectory'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { loadDirectory } from '@/lib/directory-db'
import { createServiceClient } from '@/lib/supabase/service'
import { loadTeamBoard } from '@/lib/team-board'
import { resolveThreadViewer } from '@/lib/threads/viewer'

/**
 * Directory — who's where and everyone the company calls. Every signed-in staff member; lib/directory-db.ts decides which cards they get,
 * lib/team-board.ts what each card says live. A subcontractor's own login gets a plain 404.
 */
export default async function TeamPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const viewer = await resolveThreadViewer(admin, profile)
  const [directory, board] = await Promise.all([
    loadDirectory(admin, profile, authUser.id, { viewer }),
    loadTeamBoard(admin, profile, authUser.id, { viewer }),
  ])
  if (!directory || !board) notFound()

  return (
    <PageShell width="detail">
      <TeamDirectory directory={directory} board={board} />
    </PageShell>
  )
}
