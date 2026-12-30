import { LateWords } from '@/components/ui/late-words'
import Link from 'next/link'
import { Suspense } from 'react'

import { ReminderDoneButton } from '@/components/reminders/ReminderDoneButton'
import { Button } from '@/components/ui/button'
import { Card, CardTitle } from '@/components/ui/card'
import { requireAuth } from '@/lib/auth'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canSeeInvoiceMoney, loadRecordNeeds } from '@/lib/needs-doing'
import { isFieldRole } from '@/lib/threads/visibility'
import type { FileContext } from '@/lib/customer-file/load'
import { saleIsByApproval } from '@/lib/customer-file/stage'
import { loadOrgProfile } from '@/lib/org-profile'
import { fileDb } from '@/lib/customer-file/db'

const SHOWN = 5

/**
 * "Needs doing" for THIS record: the same readers Today uses, filtered to this customer / deal (lib/needs-doing.ts), each row with
 * its one action. Only what the viewer may act on (money rows need money access; field roles see no sales or money rows).
 */
export default async function NeedsDoingStrip({ ctx }: { ctx: FileContext }) {
  const admin = fileDb()
  const orgProfile = await loadOrgProfile(admin, ctx.viewer.orgId)
  const { authUser, profile } = await requireAuth()
  const money = await canSeeInvoiceMoney(admin, profile, await resolveEffectivePermissionNames(admin, authUser.id, profile))
  const { items, failed } = await loadRecordNeeds(
    admin,
    ctx.viewer.orgId,
    { id: ctx.profile.id, fieldRole: isFieldRole(ctx.viewer), money, reminders: orgProfile.features.reminders, quote: { word: orgProfile.terms.proposal, byApproval: saleIsByApproval(orgProfile) } },
    { customerId: ctx.customer.id, dealId: ctx.deal.id, jobId: ctx.job?.id ?? null }
  )
  const shown = items.slice(0, SHOWN)
  // The header already names the one next step: an empty card must not claim "All caught up" under it.
  if (items.length === 0 && failed.length === 0) {
    if (ctx.next) return null
    // Not known yet whether there is a next step: the card only shows once it turns out there is none.
    if (ctx.nextLater) return <Suspense fallback={null}><AllCaughtUp later={ctx.nextLater} /></Suspense>
  }
  return (
    <Card role="region" aria-label="Needs doing" data-testid="needs-doing" data-tint="none" className="p-4 sm:p-5">
      <CardTitle>Needs doing</CardTitle>
      {failed.length > 0 && <p role="alert" className="mt-1 text-ui-sm font-semibold text-ink">Couldn’t load: {failed.join(', ')}.</p>}
      {items.length === 0 && failed.length === 0 && <p className="mt-1 text-ui-base text-ink">All caught up.</p>}
      {shown.length > 0 && (
        <ul className="mt-2 divide-y divide-surface-line">
          {shown.map((i) => (
            <li key={i.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="break-words text-ui-base font-semibold text-ink">{i.title}</p>
                <p className="text-ui-sm text-ink"><LateWords text={i.detail} /></p>
              </div>
              {i.action?.reminderId ? (
                <ReminderDoneButton id={i.action.reminderId} />
              ) : i.action?.href ? (
                <Button asChild variant="secondary" size="sm"><Link href={i.action.href}>{i.action.label}</Link></Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {items.length > SHOWN && <p className="mt-1 text-ui-sm text-ink">{items.length - SHOWN} more</p>}
    </Card>
  )
}

async function AllCaughtUp({ later }: { later: Promise<FileContext['next']> }) {
  if (await later) return null
  return (
    <Card role="region" aria-label="Needs doing" data-testid="needs-doing" data-tint="none" className="p-4 sm:p-5">
      <CardTitle>Needs doing</CardTitle>
      <p className="mt-1 text-ui-base text-ink">All caught up.</p>
    </Card>
  )
}
