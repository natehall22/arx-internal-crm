/**
 * Setters and canvassers may see a homeowner's contact details only for their OWN work (rule: lib/contact-scope.ts, SQL
 * arx_private.lead_mine). The connector applies the same rule to customers: a scoped person finds and reads only
 * customers that have a lead of theirs, so a connected AI app cannot be used to pull everyone's phone and email.
 * (The app's own screens still do not apply this to customer records: Known Redundancy in CLAUDE.md.)
 * The rule itself is `ownCustomerIds` in lib/contact-scope.ts (also used by the customer create door); this is the tool-context shape.
 */
import { ownCustomerIds as ownCustomerIdsFor } from '@/lib/contact-scope'
import type { ToolContext } from '@/lib/ai-connector/tools/types'

/** null = this person is not contact-scoped (no limit). Otherwise the subset of `customerIds` that are their own work. */
export async function ownCustomerIds(ctx: ToolContext, customerIds: string[]): Promise<Set<string> | null> {
  return ownCustomerIdsFor(ctx.admin, { profile: ctx.profile as never, orgId: ctx.orgId, userId: ctx.userId }, customerIds)
}
