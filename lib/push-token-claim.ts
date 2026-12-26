import { isMissingFunctionNamed } from '@/lib/supabase/errors'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Give a phone's alert token to the person who just registered it and take it off everyone else, in any company, in ONE database
 * step (`claim_phone_token`, migration 202612260130). False = that function is not in the database yet: the caller does it in two
 * steps, as before. Throws on a real database error.
 */
export async function claimPhoneToken(t: { userId: string; orgId: string; deviceToken: string; environment: string }): Promise<boolean> {
  const { data, error } = await createServiceClient().rpc('claim_phone_token', {
    p_user_id: t.userId,
    p_org_id: t.orgId,
    p_device_token: t.deviceToken,
    p_environment: t.environment,
  })
  if (error && !isMissingFunctionNamed(error, 'claim_phone_token')) throw new Error(`claim_phone_token: ${error.message}`)
  return !error && data === true
}
