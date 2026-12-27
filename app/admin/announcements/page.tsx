import Nav from '@/components/Nav'
import { requireAuth } from '@/lib/auth'
import { isOwnerProfile } from '@/lib/super-admin'

import AnnouncementsClient from './AnnouncementsClient'

export const dynamic = 'force-dynamic'

export default async function AnnouncementsPage() {
  const { profile } = await requireAuth()
  if (!isOwnerProfile(profile)) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-xl p-6 text-[#2c2c2a]">
          <h1 className="look-h1 text-ui-title text-ink">Announcements</h1>
          <p className="mt-2">Only owners can manage announcements.</p>
        </main>
      </>
    )
  }
  return (
    <>
      <Nav />
      <AnnouncementsClient />
    </>
  )
}
