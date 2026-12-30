import SettingsShell from '@/components/admin/SettingsShell'
import { EmptyState } from '@/components/ui/empty-state'
import { requireAuth } from '@/lib/auth'
import { isOwnerProfile } from '@/lib/super-admin'

import AnnouncementsClient from './AnnouncementsClient'

export const dynamic = 'force-dynamic'

export default async function AnnouncementsPage() {
  const { profile } = await requireAuth()
  if (!isOwnerProfile(profile)) {
    return (
      <SettingsShell title="Announcements">
        <EmptyState title="Only owners can manage announcements." />
      </SettingsShell>
    )
  }
  return <AnnouncementsClient />
}
