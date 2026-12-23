import Nav from '@/components/Nav'
import { requireAuth } from '@/lib/auth'
import { CHANGE_TTL_MINUTES } from '@/lib/ai-connector/config'
import { listPendingChanges, loadAiChange, personContext } from '@/lib/ai-connector/changes-review'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { formatTimeInTimezone } from '@/lib/timezone'
import { ToolError } from '@/lib/ai-connector/tools/types'
import { createServiceClient } from '@/lib/supabase/service'

import ReviewClient from './ReviewClient'

export const dynamic = 'force-dynamic'

/** A change an AI app prepared for the signed-in person: the exact change in plain words, and the only place it can be approved. */
export default async function AiChangePage({ params }: { params: { id: string } }) {
  // Not signed in on this phone: sign in at the company's own address, then come straight back here.
  const { profile } = await requireAuth({ next: `/ai-changes/${encodeURIComponent(params.id)}` })
  const ctx = await personContext({ admin: createServiceClient(), profile, userId: profile.id, orgId: profile.org_id })
  let view: Awaited<ReturnType<typeof loadAiChange>> | null = null
  try {
    view = await loadAiChange(ctx, params.id)
  } catch (e) {
    if (!(e instanceof ToolError)) throw e
  }
  // The approve-by time on the company's clock, and the person's other low-risk changes that can be approved together.
  const [zone, pending] = view ? await Promise.all([loadOrgTimeZone(ctx.admin, ctx.orgId), listPendingChanges(ctx).catch(() => [])]) : ['', []]
  const othersWaiting = pending.filter((p) => p.batchable && p.id !== view?.row.id).length
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto max-w-xl px-4 py-4 text-ink sm:py-6">
        {!view ? (
          <>
            <h1 className="text-2xl font-bold">Change not found</h1>
            <p className="mt-3 text-base">This change does not exist, or it was prepared for someone else. Only the person who asked the AI can approve it, signed in as themselves.</p>
          </>
        ) : (
          <ReviewClient
            id={view.row.id}
            appName={view.clientName}
            personName={profile.full_name ?? null}
            ttlMinutes={CHANGE_TTL_MINUTES}
            title={view.row.preview.title}
            summary={view.row.preview.summary ?? null}
            expiresAt={view.row.expires_at}
            expiresLabel={formatTimeInTimezone(view.row.expires_at, zone)}
            othersWaiting={othersWaiting}
            lines={view.row.preview.lines}
            links={view.row.preview.links}
            warnings={view.row.preview.warnings ?? []}
            status={view.expired ? 'expired' : view.row.status}
            result={view.row.result ? { summary: view.row.result.summary, links: view.row.result.links } : null}
            writesOn={ctx.writesAllowed === true}
          />
        )}
      </main>
    </div>
  )
}
