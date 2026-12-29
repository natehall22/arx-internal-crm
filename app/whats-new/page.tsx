import { requireAuth } from '@/lib/auth'
import WhatsNewView from '@/components/WhatsNewView'
import { PageShell } from '@/components/ui/page-shell'
import { MarkWhatsNewSeen } from '@/components/whats-new/seen'
import { linesFor, roleGroupFor, type AnnouncementBody } from '@/lib/announcements'
import { updateTabFrom } from '@/lib/product-updates'
import { loadProductUpdates } from '@/lib/product-updates-server'
import { createServiceClient } from '@/lib/supabase/service'
import { SIGN_IN_PARAM } from '@/lib/whats-new-landing'

export const dynamic = 'force-dynamic'

export default async function WhatsNewPage({ searchParams }: { searchParams?: { show?: string; older?: string; from?: string } }) {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const now = new Date()
  const [updates, { data }] = await Promise.all([
    loadProductUpdates(admin, authUser.id, profile),
    admin
      .from('announcements')
      .select('title, body, starts_at')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .lte('starts_at', now.toISOString())
      .order('starts_at', { ascending: false })
      .limit(5),
  ])
  // The company's newest announcement with words for this role. It stays readable here after its banner window ends.
  const group = roleGroupFor(profile.role)
  const latest = (data ?? []).find((a) => linesFor(a.body as AnnouncementBody, group).length > 0)

  return (
    <PageShell>
      <WhatsNewView
        updates={updates}
        tab={updateTabFrom(searchParams?.show)}
        older={searchParams?.older === '1'}
        announcement={latest ? { title: latest.title as string, lines: linesFor(latest.body as AnnouncementBody, group) } : null}
        fromSignIn={searchParams?.from === SIGN_IN_PARAM}
      />
      <MarkWhatsNewSeen />
    </PageShell>
  )
}
