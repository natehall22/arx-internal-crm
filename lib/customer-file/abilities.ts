import { cache } from 'react'

import { requireAuth } from '@/lib/auth'
import { customerAccessFor } from '@/lib/customer-file/customer-access'
import type { FileContext } from '@/lib/customer-file/load'
import type { ThreadViewer } from '@/lib/threads/visibility'
import { maySendForms } from '@/lib/signing/access'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * What this person may do on this file, decided ONCE per request for every part of the page (header, quick actions, in-place
 * edit): edit the customer (same rule as PATCH /api/customers/[id]: customer-edit permission, reps on their own deal only, never
 * a field role) and send a form to sign.
 */
export const loadFileAbilities = cache(async (ctx: FileContext) => {
  const { authUser, profile } = await requireAuth()
  const canSendForm = await maySendForms(createServiceClient(), profile.org_id, { id: authUser.id, role: profile.role, custom_role_id: profile.custom_role_id })
  const canEditCustomer = ctx.canEditCategory && customerAccessFor(ctx.viewer, true).edit
  return { canSendForm, canEditCustomer }
})

/**
 * Who sees the header's "New deal": the same people the Account card showed it to (company-wide viewers: owners, managers, job board) who may also edit this customer. The route
 * (POST /api/customers/[id]/add-on-opportunity) still checks customer-edit permission and a rep's own records.
 */
export function mayStartDeal(viewer: Pick<ThreadViewer, 'ownerLike' | 'managerLike' | 'jobBoard'>, canEditCustomer: boolean): boolean {
  return canEditCustomer && !!(viewer.ownerLike || viewer.managerLike || viewer.jobBoard)
}
