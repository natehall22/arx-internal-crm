import { perRequest } from '@/lib/per-request'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * ONE service client per server render for the Customer File. The "read once per request" memo (lib/per-request.ts
 * `oncePerRequest`) is kept per client, so with a client each, the file's parts read the same permissions and company
 * settings again and again.
 */
export const fileDb = perRequest(() => createServiceClient())
