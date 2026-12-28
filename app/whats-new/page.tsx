import { requireAuth } from '@/lib/auth'
import WhatsNewView from '@/components/WhatsNewView'
import { PageShell } from '@/components/ui/page-shell'
import { MarkWhatsNewSeen } from '@/components/whats-new/seen'
import { pickAnnouncement, type AnnouncementRow } from '@/lib/announcements'
import { newestMarker, updateTabFrom } from '@/lib/product-updates'
import { loadProductUpdates } from '@/lib/product-updates-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export default async function WhatsNewPage({ searchParams }: { searchParams?: { show?: string; older?: string } }) {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const now = new Date()
  const [updates, { data }] = await Promise.all([
    loadProductUpdates(admin, authUser.id, profile),
    admin
      .from('announcements')
      .select('id, title, body, link_url, starts_at, ends_at, active')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .lte('starts_at', now.toISOString())
      .order('starts_at', { ascending: false })
      .limit(5),
  ])
  // The company's current announcement with words for this role (closing the banner does not hide it here).
  const picked = pickAnnouncement((data ?? []) as AnnouncementRow[], new Set(), profile.role, now)

  return (
    <PageShell>
      <WhatsNewView
        updates={updates}
        tab={updateTabFrom(searchParams?.show)}
        older={searchParams?.older === '1'}
        announcement={picked ? { title: picked.announcement.title, lines: picked.lines } : null}
      />
      <MarkWhatsNewSeen user={profile.id} latest={newestMarker(updates)} />
    </PageShell>
  )
}
