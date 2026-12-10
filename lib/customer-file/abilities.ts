import { cache } from 'react'

import { requireAuth } from '@/lib/auth'
import { isRepLikeCustomerRecordRole } from '@/lib/permissions'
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
 * Who sees the header's "New deal" (ONE rule for the deal page and the no-deal page): the Account card's old audience (company-wide viewers:
 * owners, managers, job board) who may edit this customer (`canEditCustomer`: customers:edit, as each page already works it out), never a
 * field role (as `mayQuote`) and never a rep-like role (the route lets them in only for their own records, which the header does not look up).
 * The route (POST /api/customers/[id]/add-on-opportunity) still decides.
 */
export function mayStartDeal(viewer: Pick<ThreadViewer, 'ownerLike' | 'managerLike' | 'jobBoard' | 'fieldRoleLike'>, canEditCustomer: boolean, role: string | null | undefined): boolean {
  return canEditCustomer && !viewer.fieldRoleLike && !isRepLikeCustomerRecordRole(role) && !!(viewer.ownerLike || viewer.managerLike || viewer.jobBoard)
}
