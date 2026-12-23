import Nav from '@/components/Nav'
import { requireAuth } from '@/lib/auth'
import { listPendingChanges, personContext } from '@/lib/ai-connector/changes-review'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { createServiceClient } from '@/lib/supabase/service'
import { formatTimeInTimezone } from '@/lib/timezone'

import BatchClient from './BatchClient'

export const dynamic = 'force-dynamic'

/** Every change the signed-in person's AI app prepared that is still waiting: low-risk ones approved together, the rest one at a time. */
export default async function AiChangesPage() {
  const { profile } = await requireAuth({ next: '/ai-changes' })
  const ctx = await personContext({ admin: createServiceClient(), profile, userId: profile.id, orgId: profile.org_id })
  const [items, zone] = await Promise.all([listPendingChanges(ctx), loadOrgTimeZone(ctx.admin, ctx.orgId)])
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto max-w-xl px-4 py-4 text-ink sm:py-6">
        <BatchClient
          writesOn={ctx.writesAllowed === true}
          items={items.map((i) => ({ id: i.id, title: i.title, summary: i.summary, lines: i.lines, warnings: i.warnings, appName: i.appName, expiresLabel: formatTimeInTimezone(i.expiresAt, zone), batchable: i.batchable }))}
        />
      </main>
    </div>
  )
}
