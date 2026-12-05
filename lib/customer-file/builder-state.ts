/**
 * What a builder's Customer File needs in the header and Overview, from the data the file already loads (server only).
 * `loadBuilderState` is null for everyone who is not a builder (see lib/builder-customer.ts) — and for any company without property
 * tools it returns before reading anything, so roofing pays nothing and renders as it did.
 */
import { builderStateFrom, type BuilderState } from '@/lib/builder-customer'
import { loadCustomerExtrasOnce } from '@/lib/customer-file/customer-extras'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import type { ThreadViewer } from '@/lib/threads/visibility'

export async function loadBuilderState(viewer: ThreadViewer, customerId: string, category: string | null): Promise<BuilderState | null> {
  if (!(await isOrgFeatureOn(viewer.orgId, 'projectTools'))) return null
  const extras = await loadCustomerExtrasOnce(createServiceClient(), viewer, customerId).catch(() => null)
  return builderStateFrom(customerId, category, extras)
}

export { builderStateFrom, type BuilderState }
