/**
 * What a builder's Customer File needs in the header and Overview (server only). `loadBuilderState` is null for every customer who is
 * not in the new-build category, decided from the category the caller already has BEFORE any read; and for any company without
 * property tools it returns before reading the customer's records. Non-builders (and roofing) pay nothing.
 */
import { builderStateFrom, NEW_BUILD_CATEGORY, type BuilderState } from '@/lib/builder-customer'
import { loadCustomerExtrasOnce } from '@/lib/customer-file/customer-extras'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import type { ThreadViewer } from '@/lib/threads/visibility'

export async function loadBuilderState(viewer: ThreadViewer, customerId: string, category: string | null): Promise<BuilderState | null> {
  if (String(category ?? '').trim() !== NEW_BUILD_CATEGORY) return null
  const projectTools = await isOrgFeatureOn(viewer.orgId, 'projectTools')
  if (!projectTools) return null
  const extras = await loadCustomerExtrasOnce(createServiceClient(), viewer, customerId).catch(() => null)
  return builderStateFrom({ customerId, category, projectTools, extras })
}

export { builderStateFrom, type BuilderState }
