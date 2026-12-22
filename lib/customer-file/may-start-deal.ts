import { isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { seesCompanyRecords, type ThreadViewer } from '@/lib/threads/visibility'

/**
 * Who sees the header's "New deal" (ONE rule for the deal page and the no-deal page): the Account card's old audience (company-wide viewers:
 * owners, managers, job board) who may edit this customer (`canEditCustomer`: customers:edit, as each page already works it out), never a
 * field role (as `mayQuote`) and never a rep-like role (the route lets them in only for their own records, which the header does not look up).
 * The route (POST /api/customers/[id]/add-on-opportunity) still decides.
 */
export function mayStartDeal(viewer: Pick<ThreadViewer, 'ownerLike' | 'managerLike' | 'jobBoard' | 'fieldRoleLike'> & { closerLike?: boolean }, canEditCustomer: boolean, role: string | null | undefined): boolean {
  return canEditCustomer && !viewer.fieldRoleLike && !isRepLikeCustomerRecordRole(role) && seesCompanyRecords({ ...viewer, closerLike: viewer.closerLike === true })
}

/**
 * Who may add a customer by hand with no deal ("Save builder"; POST /api/customers): the same people as the header's "New deal" (`mayStartDeal`),
 * because a customer with no deal opens only for company-wide viewers (a rep or a field role would save a file they cannot open).
 * One rule, not a second list.
 */
export const mayAddCustomer = mayStartDeal
